import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { AdminApiError } from "@/lib/admin/auth";
import { slotEnd, type Interval } from "./slots";

export const googleScopes = ["openid", "https://www.googleapis.com/auth/calendar.events.freebusy", "https://www.googleapis.com/auth/calendar.app.created"];
export const googleEmailScope = "https://www.googleapis.com/auth/userinfo.email";
export const googleCalendarListScope = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
export const maxBusyCalendars = 20;
export const callbackPath = "/api/admin/video-calls/google/callback";

export function googleConfig() {
  const id = process.env.VIDEO_GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.VIDEO_GOOGLE_CLIENT_SECRET?.trim();
  const origin = process.env.VIDEO_GOOGLE_ORIGIN?.trim();
  const raw = process.env.VIDEO_GOOGLE_ENCRYPTION_KEY;
  const key = Buffer.from(raw ?? "", "base64");
  if (!id || !secret || !origin || key.length !== 32) throw new AdminApiError(503, "Collegamento Google non configurato.");
  const base = new URL(origin);
  if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") throw new AdminApiError(503, "Origine Google non valida.");
  return { id, secret, key, origin: base.origin, redirect: base.origin + callbackPath };
}

export function seal(value: string, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", googleConfig().key, iv);
  cipher.setAAD(Buffer.from(purpose));
  return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

export function open(value: string, purpose: string) {
  const bytes = Buffer.from(value, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", googleConfig().key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(purpose));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8");
}

export class GoogleError extends Error {
  constructor(readonly status: number, readonly oauthCode?: "invalid_client" | "invalid_grant" | "unauthorized_client") { super("Google Calendar non disponibile."); }
}

export async function oauthToken(params: Record<string, string>) {
  const config = googleConfig();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(6000),
    body: new URLSearchParams({ client_id: config.id, client_secret: config.secret, ...params }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = body?.error;
    throw new GoogleError(response.status,
      code === "invalid_client" || code === "invalid_grant" || code === "unauthorized_client" ? code : undefined);
  }
  const token = await response.json() as { access_token: string; refresh_token?: string; scope?: string };
  if (!token.access_token) throw new Error("Token Google mancante.");
  return token;
}

export async function accessToken(memberId: string, encrypted: string) {
  return (await oauthToken({ grant_type: "refresh_token", refresh_token: open(encrypted, memberId) })).access_token;
}

async function request<T>(url: string, token: string, method = "GET", data?: object, signal = AbortSignal.timeout(6000)): Promise<T> {
  const response = await fetch(url, { method, cache: "no-store", signal,
    headers: { Authorization: `Bearer ${token}`, ...(data ? { "Content-Type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) throw new GoogleError(response.status);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const api = "https://www.googleapis.com/calendar/v3";
export function googleSubject(token: string) {
  return request<{ sub: string; email?: string; email_verified?: boolean }>("https://openidconnect.googleapis.com/v1/userinfo", token);
}
type GoogleCalendar = { id: string; conferenceProperties?: { allowedConferenceSolutionTypes?: string[] } };
export class GoogleCalendarResponseError extends Error {
  constructor(readonly reason: "timeout" | "transport" | "invalid-response") {
    super("Risposta calendario Google non verificabile.");
  }
}

export async function videoGoogleCalendar(token: string, existingId?: string | null) {
  const signal = AbortSignal.timeout(existingId ? 6000 : 20_000);
  let calendar: GoogleCalendar;
  try {
    calendar = existingId
      ? await request<GoogleCalendar>(api + "/calendars/" + encodeURIComponent(existingId), token, "GET", undefined, signal)
      : await request<GoogleCalendar>(api + "/calendars", token, "POST", { summary: "Videochiamate Lead Host", timeZone: "Europe/Rome" }, signal);
  } catch (error) {
    if (error instanceof GoogleError) throw error;
    const name = error && typeof error === "object" && "name" in error ? error.name : undefined;
    if (signal.aborted || name === "TimeoutError") throw new GoogleCalendarResponseError("timeout");
    if (name === "SyntaxError") throw new GoogleCalendarResponseError("invalid-response");
    // Never retry calendar creation here: Google may have accepted the original POST.
    throw new GoogleCalendarResponseError("transport");
  }
  if (typeof calendar?.id !== "string" || !calendar.id.trim()) throw new GoogleCalendarResponseError("invalid-response");
  // Calendar may omit this optional capability field. Verify Meet at event creation in that case.
  const conferences = calendar.conferenceProperties?.allowedConferenceSolutionTypes;
  return { id: calendar.id, meetUnsupported: Array.isArray(conferences) && !conferences.includes("hangoutsMeet") };
}
type CalendarListEntry = { id: string; summary?: string; summaryOverride?: string; primary?: boolean };
export async function listGoogleCalendars(token: string, videoCalendarId: string) {
  const entries = new Map<string, { id: string; name: string; primary: boolean }>();
  const signal = AbortSignal.timeout(6000);
  let pageToken: string | undefined;
  do {
    const query = new URLSearchParams({ maxResults: "250", fields: "nextPageToken,items(id,summary,summaryOverride,primary)" });
    if (pageToken) query.set("pageToken", pageToken);
    const page = await request<{ items?: CalendarListEntry[]; nextPageToken?: string }>(
      api + "/users/me/calendarList?" + query, token, "GET", undefined, signal,
    );
    for (const entry of page.items ?? []) {
      if (!entry.id || entry.id === videoCalendarId) continue;
      const id = entry.primary ? "primary" : entry.id;
      entries.set(id, { id, name: entry.summaryOverride || entry.summary || "Calendario Google", primary: entry.primary === true });
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  // The primary alias also works if the main calendar was hidden from the list.
  if (!entries.has("primary")) entries.set("primary", { id: "primary", name: "Calendario principale", primary: true });
  return [...entries.values()].sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name, "it"));
}

export async function googleBusy(token: string, timeMin: string, timeMax: string, calendarIds: string[] | null = null) {
  const ids = calendarIds ?? ["primary"];
  if (!ids.length || ids.length > maxBusyCalendars) throw new Error("Selezione calendari non valida.");
  const result = await request<{ calendars?: Record<string, { busy?: Interval[]; errors?: unknown[] }> }>(
    api + "/freeBusy", token, "POST", { timeMin, timeMax, items: ids.map(id => ({ id })) },
  );
  const calendars = result.calendars ?? {};
  const unmatched = Object.keys(calendars).filter(id => !ids.includes(id));
  return ids.flatMap(id => {
    // Google may resolve the primary alias to the underlying email/calendar ID.
    const key = id === "primary" && !Object.hasOwn(calendars, id) && unmatched.length === 1 ? unmatched[0] : id;
    const calendar = Object.hasOwn(calendars, key) ? calendars[key] : undefined;
    if (calendar?.errors?.length || !Array.isArray(calendar?.busy) ||
      !calendar.busy.every(i => i && Number.isFinite(Date.parse(i.start)) && Date.parse(i.end) > Date.parse(i.start))) {
      throw new Error("Disponibilita Google non verificabile.");
    }
    return calendar.busy;
  });
}

type VideoEvent = {
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  attendees?: Array<{ email: string }>;
  hangoutLink?: string;
  status?: string;
  conferenceData?: { createRequest?: { status?: { statusCode?: string } } };
};
const sameTime = (a: string | undefined, b: string) => Date.parse(a ?? "") === Date.parse(b);

export async function syncGoogleEvent(token: string, calendar: string, call: {
  id: string; operation_id: string; status: string; starts_at: string; next_starts_at: string | null; guest_email: string;
}) {
  const collection = api + "/calendars/" + encodeURIComponent(calendar) + "/events";
  const id = call.id.replaceAll("-", "");
  const url = collection + "/" + id;
  const readEvent = () => request<VideoEvent>(url, token).catch(error => {
    if (error instanceof GoogleError && error.status === 404) return null;
    throw error;
  });
  if (call.status === "cancelling") {
    try { await request(url + "?sendUpdates=all", token, "DELETE"); }
    catch (error) {
      if (!(error instanceof GoogleError) || ![404, 410].includes(error.status)) throw error;
      // Distinguish an absent event from a calendar the account can no longer access.
      await request(api + "/calendars/" + encodeURIComponent(calendar), token);
    }
    return null;
  }
  const start = call.next_starts_at ?? call.starts_at;
  const end = slotEnd(start);
  const time = { start: { dateTime: start }, end: { dateTime: end } };
  let event = await readEvent();
  if (!event && call.status === "creating") {
    try {
      event = await request<VideoEvent>(collection + "?conferenceDataVersion=1", token, "POST", {
        id, summary: "Videochiamata Lead Host", transparency: "opaque", ...time,
        conferenceData: { createRequest: { requestId: call.operation_id, conferenceSolutionKey: { type: "hangoutsMeet" } } },
      });
    } catch (error) {
      if (!(error instanceof GoogleError) || error.status !== 409) throw error;
      event = await readEvent();
    }
  }
  if (!event || event.status === "cancelled") throw new Error("Evento Google non disponibile.");
  if (!event.hangoutLink && event.conferenceData?.createRequest?.status?.statusCode === "pending") {
    await new Promise(resolve => setTimeout(resolve, 750));
    event = (await readEvent()) ?? event;
  }
  if (!event.hangoutLink?.startsWith("https://meet.google.com/")) throw new Error("Link Meet non disponibile.");
  if (!sameTime(event.start?.dateTime, start) || !sameTime(event.end?.dateTime, end) ||
      !event.attendees?.some(a => a.email.toLowerCase() === call.guest_email.toLowerCase())) {
    await request(url + "?conferenceDataVersion=1&sendUpdates=all", token, "PATCH", {
      ...time, attendees: [{ email: call.guest_email }], guestsCanInviteOthers: false,
    });
  }
  return event.hangoutLink;
}
