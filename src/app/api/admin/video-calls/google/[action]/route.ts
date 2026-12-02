import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getServerSessionProfile } from "@/lib/auth/server-session";
import { assertVideoCallsEnabled, privateHeaders, videoDb, videoPilotFor } from "@/lib/video-calls/server";
import { accessToken, callbackPath, videoGoogleCalendar, googleBusy, googleConfig, googleScopes, googleEmailScope, googleCalendarListScope, googleSubject, listGoogleCalendars, maxBusyCalendars, oauthToken, open, seal, GoogleError, GoogleCalendarResponseError } from "@/lib/video-calls/google";

export const maxDuration = 60;

const cookie = "leadhost_video_google";
type State = { nonce: string; verifier: string; profileId: string; exp: number; calendars?: boolean };
const selection = z.object({ ids: z.array(z.string().min(1).max(1024)).min(1).max(maxBusyCalendars) }).strict();
const calendarJson = (body: object, status = 200) => NextResponse.json(body, { status, headers: privateHeaders });
const notBookable = "Il collegamento Google e riservato ai membri abilitati alle videochiamate.";

async function calendarSettings(memberId: string, ids?: string[]) {
  const db = videoDb();
  const entry = await db.from("team_video_hosts").select("enabled,google_calendar_id,google_refresh_secret,google_busy_calendar_ids").eq("member_id", memberId).maybeSingle();
  if (entry.error) return calendarJson({ error: "Impostazioni Google non disponibili." }, 503);
  const host = entry.data;
  if (!host?.enabled) return calendarJson({ error: notBookable }, 403);
  if (!host?.google_refresh_secret || !host.google_calendar_id) {
    return calendarJson({ error: "Collega prima Google Calendar." }, 409);
  }
  const selected: string[] = host.google_busy_calendar_ids ?? ["primary"];
  try {
    const token = await accessToken(memberId, host.google_refresh_secret);
    const calendars = await listGoogleCalendars(token, host.google_calendar_id).catch(error => {
      if (error instanceof GoogleError && error.status === 403) return null;
      throw error;
    });
    if (!calendars) return calendarJson({ needsConsent: true, selected });
    if (!ids) return calendarJson({ calendars, selected });
    const valid = new Set(calendars.map(c => c.id));
    if (ids.some(id => !valid.has(id))) {
      return calendarJson({ error: "Uno dei calendari non e piu disponibile. Aggiorna l'elenco." }, 400);
    }
    const now = new Date();
    try { await googleBusy(token, now.toISOString(), new Date(now.getTime() + 60_000).toISOString(), ids); }
    catch { return calendarJson({ error: "Google non riesce a verificare tutti i calendari selezionati. Controlla l'accesso e riprova." }, 409); }
    const saved = await db.from("team_video_hosts").update({ google_busy_calendar_ids: ids })
      .eq("member_id", memberId).eq("enabled", true).eq("google_refresh_secret", host.google_refresh_secret).select("member_id").maybeSingle();
    if (saved.error) return calendarJson({ error: "Impossibile salvare i calendari." }, 503);
    if (!saved.data) return calendarJson({ error: "Il collegamento Google e cambiato. Aggiorna l'elenco." }, 409);
    return calendarJson({ calendars, selected: ids });
  } catch {
    return calendarJson({ error: "Google Calendar non verificabile. Riprova o ricollega lo stesso account." }, 503);
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  try { assertVideoCallsEnabled(); } catch { return new NextResponse(null, { status: 404 }); }
  const session = await getServerSessionProfile();
  if (!session || session.teamAccess?.status !== "active" || session.teamAccess.mustChangePassword) {
    return new NextResponse(null, { status: 403 });
  }
  try { assertVideoCallsEnabled(session.profile.email); } catch { return new NextResponse(null, { status: 404 }); }
  const pilot = videoPilotFor(session.profile.email);
  if (pilot && session.profile.email.toLowerCase() !== pilot.member) return new NextResponse(null, { status: 403 });
  const memberId = session.teamAccess.memberId;
  if (action === "calendars") return calendarSettings(memberId);
  if (action !== "connect" && action !== "callback") return new NextResponse(null, { status: 404 });
  const settings = new URL("/admin/videochiamate", request.url);
  let step = "config";
  let calendarStartedAt: number | undefined;
  function finish(result: string) {
    settings.searchParams.set("google", result);
    const response = NextResponse.redirect(settings);
    response.cookies.set(cookie, "", { path: callbackPath, maxAge: 0 });
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  try {
    const config = googleConfig();
    if (request.nextUrl.origin !== config.origin) return new NextResponse(null, { status: 400 });
    const db = videoDb();
    step = "storage";
    const eligibility = await db.from("team_video_hosts").select("enabled").eq("member_id", memberId).maybeSingle();
    if (eligibility.error) throw eligibility.error;
    if (!eligibility.data?.enabled) return finish("not-bookable");
    if (action === "connect") {
      const state: State = {
        nonce: randomBytes(24).toString("base64url"), verifier: randomBytes(32).toString("base64url"),
        profileId: session.profile.id, exp: Date.now() + 600_000,
        calendars: request.nextUrl.searchParams.get("calendars") === "1",
      };
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: config.id, redirect_uri: config.redirect, response_type: "code",
        scope: [...googleScopes, ...(pilot ? [googleEmailScope] : []), ...(state.calendars ? [googleCalendarListScope] : [])].join(" "),
        include_granted_scopes: "true", access_type: "offline", prompt: "consent select_account", state: state.nonce,
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(state.verifier).digest("base64url"),
      }).toString();
      const response = NextResponse.redirect(url);
      response.cookies.set(cookie, seal(JSON.stringify(state), "video-oauth"), {
        httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "lax", maxAge: 600, path: callbackPath,
      });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    step = "state";
    const encoded = request.cookies.get(cookie)?.value;
    const code = request.nextUrl.searchParams.get("code");
    if (!encoded) throw new Error("Cookie OAuth non disponibile.");
    const state = JSON.parse(open(encoded, "video-oauth")) as State;
    if (state.exp < Date.now() || state.profileId !== session.profile.id || state.nonce !== request.nextUrl.searchParams.get("state")) throw new Error("OAuth non valido.");
    if (request.nextUrl.searchParams.get("error") === "access_denied") return finish("permission");
    if (!code) throw new Error("Codice OAuth mancante.");
    step = "token";
    const token = await oauthToken({ grant_type: "authorization_code", code, code_verifier: state.verifier, redirect_uri: config.redirect });
    if (!googleScopes.slice(1).every(scope => token.scope?.split(/\s+/).includes(scope))) return finish("permission");
    if (state.calendars && !token.scope?.split(/\s+/).includes(googleCalendarListScope)) return finish("calendar-permission");
    if (!token.refresh_token) return finish("offline");
    step = "identity";
    const { sub, email, email_verified } = await googleSubject(token.access_token);
    if (!sub) throw new Error("Account Google non verificabile.");
    if (pilot && (!email_verified || email?.toLowerCase() !== pilot.member)) {
      return finish("pilot-account");
    }
    step = "storage";
    const existing = await db.from("team_video_hosts").select("enabled,google_subject,google_calendar_id").eq("member_id", memberId).maybeSingle();
    if (existing.error) throw existing.error;
    if (!existing.data?.enabled) return finish("not-bookable");
    const duplicate = await db.from("team_video_hosts").select("member_id").eq("google_subject", sub).neq("member_id", memberId).maybeSingle();
    if (duplicate.error) throw duplicate.error;
    if (duplicate.data || (existing.data?.google_subject && existing.data.google_subject !== sub)) return finish("account");
    if (state.calendars && !existing.data?.google_calendar_id) return finish("calendar-permission");
    step = "availability";
    const now = new Date();
    await googleBusy(token.access_token, now.toISOString(), new Date(now.getTime() + 60_000).toISOString());
    step = "calendar";
    calendarStartedAt = Date.now();
    const calendar = await videoGoogleCalendar(token.access_token, existing.data?.google_calendar_id);
    if (calendar.meetUnsupported && existing.data?.google_calendar_id) return finish("meet");
    step = "storage";
    const result = await db.from("team_video_hosts").update({
      google_subject: sub, google_calendar_id: calendar.id,
      google_refresh_secret: calendar.meetUnsupported ? null : seal(token.refresh_token, memberId),
    }).eq("member_id", memberId).eq("enabled", true).select("member_id").maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) return finish("not-bookable");
    return finish(calendar.meetUnsupported ? "meet" : state.calendars ? "calendars-connected" : "connected");
  } catch (error) {
    // Never log Google's response, callback URL, tokens, state, or account details.
    const provider = error instanceof GoogleError ? error : null;
    const calendarError = error instanceof GoogleCalendarResponseError ? error.reason : undefined;
    console.warn("video_google_connect_failed", { step, status: provider?.status, oauthCode: provider?.oauthCode, calendarError,
      calendarElapsedMs: step === "calendar" && calendarStartedAt !== undefined ? Date.now() - calendarStartedAt : undefined });
    if (provider?.oauthCode === "invalid_client" || provider?.oauthCode === "unauthorized_client") return finish("client");
    if (provider?.oauthCode === "invalid_grant") return finish("state");
    if (calendarError && step === "calendar") return finish("calendar-unconfirmed");
    return finish(step);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  try { assertVideoCallsEnabled(); } catch { return new NextResponse(null, { status: 404 }); }
  const { action } = await params;
  if (!["disconnect", "calendars"].includes(action) || request.headers.get("origin") !== request.nextUrl.origin ||
      request.headers.get("x-leadhost-video") !== "1") return new NextResponse(null, { status: 403 });
  const user = await getServerSessionProfile();
  if (!user || user.teamAccess?.status !== "active" || user.teamAccess.mustChangePassword) return new NextResponse(null, { status: 403 });
  try { assertVideoCallsEnabled(user.profile.email); } catch { return new NextResponse(null, { status: 404 }); }
  if (action === "calendars") {
    const pilot = videoPilotFor(user.profile.email);
    if (pilot && user.profile.email.toLowerCase() !== pilot.member) return new NextResponse(null, { status: 403 });
    const parsed = selection.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return calendarJson({ error: "Seleziona da 1 a 20 calendari." }, 400);
    return calendarSettings(user.teamAccess.memberId, [...new Set(parsed.data.ids)]);
  }
  const db = videoDb();
  const memberId = user.teamAccess.memberId;
  const current = await db.from("team_video_hosts").select("google_refresh_secret").eq("member_id", memberId).maybeSingle();
  if (current.error) return new NextResponse(null, { status: 503 });
  const secret = current.data?.google_refresh_secret;
  if (!secret) return new NextResponse(null, { status: 204 });
  const saved = await db.from("team_video_hosts").update({ google_refresh_secret: null }).eq("member_id", memberId).eq("google_refresh_secret", secret);
  if (saved.error) return new NextResponse(null, { status: 503 });
  return new NextResponse(null, { status: 204 });
}
