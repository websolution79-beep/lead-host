import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AdminApiError, adminApiErrorResponse, requireTeamCalendarAccess } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { TEAM_TIME_ZONE, type CalendarEntry } from "@/lib/team-calendar";
import { accessToken, googleBusy, syncGoogleEvent } from "@/lib/video-calls/google";
import { isVideoSlotFree, slotEnd, type Interval } from "@/lib/video-calls/slots";
import { assertVideoCallsEnabled, privateHeaders, publicCall, videoDb, videoPilotFor, type Host, type VideoCall } from "@/lib/video-calls/server";

const uuid = z.string().uuid();
const start = z.string().datetime({ offset: true });
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), leadId: uuid, memberId: uuid, startsAt: start }),
  z.object({ action: z.literal("create-manual"), memberId: uuid, startsAt: start, guest: z.object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(254),
    phone: z.string().trim().max(32).regex(/^\+?[0-9() .-]+$/).refine(value =>
      /^\d{6,17}$/.test(value.replace(/\D/g, ""))),
  }).strict() }).strict(),
  z.object({ action: z.literal("move"), id: uuid, startsAt: start, updatedAt: start }),
  z.object({ action: z.literal("cancel"), id: uuid, updatedAt: start }),
  z.object({ action: z.literal("retry"), id: uuid, updatedAt: start }),
  z.object({ action: z.literal("host"), memberId: uuid, enabled: z.boolean() }),
]);
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: privateHeaders });

async function authorize(request: NextRequest) {
  assertVideoCallsEnabled();
  const viewer = await requireTeamCalendarAccess(request);
  assertVideoCallsEnabled(viewer.profile.email);
  return { ...viewer, pilot: videoPilotFor(viewer.profile.email) };
}

async function pilotMemberId(email: string) {
  const db = videoDb();
  const profile = await db.from("profiles").select("id,status").eq("email", email).maybeSingle();
  if (profile.error) throw profile.error;
  if (!profile.data || profile.data.status !== "active") throw new AdminApiError(409, "Profilo del pilota non disponibile.");
  const member = await db.from("team_members").select("id").eq("profile_id", profile.data.id).eq("status", "active").maybeSingle();
  if (member.error) throw member.error;
  if (!member.data) throw new AdminApiError(409, "Membro del pilota non disponibile.");
  return member.data.id as string;
}

async function readShifts(members: string[], from: string, to: string) {
  if (!members.length) return [];
  const result = await videoDb().from("team_calendar_entries")
    .select("id,member_id,kind,start_date,end_date,all_day,start_time,end_time,repeats_weekly,repeat_until,updated_at", { count: "exact" })
    .in("member_id", members).lt("start_date", to).or(`end_date.gte.${from},repeat_until.gte.${from}`).limit(1000);
  if (result.error || result.count !== result.data?.length) throw new AdminApiError(503, "Fasce di lavoro non verificabili.");
  return result.data as CalendarEntry[];
}

async function readCalls(from: string, to: string, memberId?: string, pilotGuest?: string) {
  let query = videoDb().from("team_video_calls").select("*", { count: "exact" }).neq("status", "cancelled")
    .or(`and(starts_at.gt.${new Date(Date.parse(from) - 30 * 60_000).toISOString()},starts_at.lt.${to}),and(next_starts_at.gt.${new Date(Date.parse(from) - 30 * 60_000).toISOString()},next_starts_at.lt.${to})`).limit(1000);
  if (memberId) query = query.eq("member_id", memberId);
  if (pilotGuest) query = query.is("owner_request_id", null).eq("guest_email", pilotGuest);
  const result = await query;
  if (result.error || result.count !== result.data?.length) throw new AdminApiError(503, "Prenotazioni non verificabili.");
  return result.data as VideoCall[];
}

const intervals = (calls: VideoCall[]) => calls.flatMap(call =>
  [call.starts_at, call.next_starts_at].flatMap(time => time ? [{ start: time, end: slotEnd(time) }] : []));

async function findVideoStage(db: ReturnType<typeof videoDb>) {
  const stages = await db.from("admin_lead_pipeline_stages").select("id").ilike("name", "Videochiamata").limit(2);
  if (stages.error) throw stages.error;
  if (stages.data.length !== 1) throw new AdminApiError(409, "La pipeline deve avere una sola colonna chiamata Videochiamata.");
  return stages.data[0].id as string;
}

async function leadStage(db: ReturnType<typeof videoDb>, leadId: string) {
  const lead = await db.from("owner_requests").select("status,review_pipeline_stage_id").eq("id", leadId).maybeSingle();
  if (lead.error) throw lead.error;
  return lead.data;
}

export async function GET(request: NextRequest) {
  try {
    const viewer = await authorize(request);
    const db = videoDb();
    const query = request.nextUrl.searchParams;
    if (viewer.pilot && (query.has("lead") || query.has("leadSearch"))) throw new AdminApiError(403, "Il pilota non accede ai lead reali.");
    if (query.has("lead")) {
      if (!viewer.isSuperAdmin && !hasAdminPermission(viewer.permissions, "leads")) throw new AdminApiError(403, "Dettaglio lead non autorizzato.");
      const leadId = uuid.safeParse(query.get("lead"));
      if (!leadId.success) throw new AdminApiError(400, "Lead non valido.");
      const ownerId = leadId.data;
      const [result, lead, verification] = await Promise.all([
        db.from("team_video_calls").select("*").eq("owner_request_id", ownerId)
          .neq("status", "cancelled").order("starts_at", { ascending: false }).limit(1).maybeSingle(),
        leadStage(db, ownerId),
        db.from("team_lead_verification_claims").select("status").eq("owner_request_id", ownerId).eq("status", "confirmed").maybeSingle(),
      ]);
      if (result.error) throw result.error;
      if (verification.error) throw verification.error;
      const leadInfo = { inPipeline: lead?.status === "to_verify", verified: Boolean(verification.data) };
      let call = result.data;
      if (!call) {
        const cancelled = await db.from("team_video_calls").select("*").eq("owner_request_id", ownerId)
          .eq("status", "cancelled").order("updated_at", { ascending: false }).limit(1).maybeSingle();
        if (cancelled.error) throw cancelled.error;
        call = cancelled.data;
      }
      if (!call) return json({ call: null, ...leadInfo });
      const member = call.member_id ? await db.from("team_members").select("profile_id").eq("id", call.member_id).maybeSingle() : { data: null, error: null };
      if (member.error) throw member.error;
      const person = member.data ? await db.from("profiles").select("first_name,last_name").eq("id", member.data.profile_id).maybeSingle() : null;
      if (person?.error) throw person.error;
      return json({ call: publicCall(call as VideoCall), member: [person?.data?.first_name, person?.data?.last_name].filter(Boolean).join(" "), ...leadInfo });
    }
    if (query.has("leadSearch")) {
      if (!viewer.isSuperAdmin && !hasAdminPermission(viewer.permissions, "leads")) throw new AdminApiError(403, "Ricerca lead non autorizzata.");
      const words = (query.get("leadSearch") ?? "").match(/[\p{L}\p{N}]+/gu)?.slice(0, 3) ?? [];
      if (words.join("").length < 2) return json({ leads: [] });
      let leads = db.from("owner_contacts").select("owner_request_id,first_name,last_name").not("email", "is", null).limit(15);
      for (const word of words) {
        const term = word.slice(0, 30);
        leads = leads.or(`first_name.ilike.*${term}*,last_name.ilike.*${term}*`);
      }
      const result = await leads.order("owner_request_id");
      if (result.error) throw result.error;
      return json({ leads: result.data });
    }
    const pilotId = viewer.pilot ? await pilotMemberId(viewer.pilot.member) : undefined;
    let membersQuery = db.from("team_members").select("id,profile_id,status").order("created_at");
    if (pilotId) membersQuery = membersQuery.eq("id", pilotId);
    const members = await membersQuery;
    if (members.error) throw members.error;
    const [hostsResult, profiles] = await Promise.all([
      pilotId ? db.from("team_video_hosts").select("member_id,enabled,google_calendar_id,google_refresh_secret,google_busy_calendar_ids").eq("member_id", pilotId)
        : db.from("team_video_hosts").select("member_id,enabled,google_calendar_id,google_refresh_secret,google_busy_calendar_ids"),
      members.data.length ? db.from("profiles").select("id,first_name,last_name,status").in("id", members.data.map(m => m.profile_id))
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (hostsResult.error || profiles.error) throw hostsResult.error ?? profiles.error;
    const hosts = new Map((hostsResult.data as Host[]).map(h => [h.member_id, h]));
    const people = new Map(profiles.data.map(p => [p.id, p]));
    const roster = members.data.map(m => {
      const person = people.get(m.profile_id);
      const host = hosts.get(m.id);
      return { id: m.id, name: [person?.first_name, person?.last_name].filter(Boolean).join(" ") || "Membro del team",
        active: m.status === "active" && person?.status === "active", enabled: host?.enabled === true,
        connected: Boolean(host?.google_refresh_secret && host.google_calendar_id) };
    });
    const viewerHost = roster.find(m => m.id === viewer.teamMemberId);
    const viewerInfo = { isSuperAdmin: viewer.isSuperAdmin, memberId: viewer.teamMemberId,
      connected: Boolean(viewerHost?.connected), canConnectGoogle: Boolean(viewerHost?.active && viewerHost.enabled) };
    if (query.get("settings") === "1") {
      if (!viewer.isSuperAdmin) throw new AdminApiError(403, "Ruolo Super Admin richiesto.");
      return json({ roster, viewer: viewerInfo });
    }
    const raw = query.get("week") ?? "";
    const week = DateTime.fromISO(raw, { zone: TEAM_TIME_ZONE }).startOf("week");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !week.isValid ||
      Math.abs(week.diffNow("days").days) > 370) throw new AdminApiError(400, "Settimana non valida.");
    const to = week.plus({ days: 7 });
    const first = week.toUTC().toISO()!;
    const last = to.toUTC().toISO()!;
    const movingId = uuid.safeParse(query.get("moving"));
    let movingQuery = movingId.success ? db.from("team_video_calls").select("member_id").eq("id", movingId.data).eq("status", "confirmed") : null;
    if (movingQuery && viewer.pilot && pilotId) movingQuery = movingQuery.eq("member_id", pilotId).is("owner_request_id", null).eq("guest_email", viewer.pilot.operator);
    const moving = movingQuery ? await movingQuery.maybeSingle() : null;
    if (moving?.error) throw moving.error;
    const eligible = roster.filter(m => m.active && (m.enabled || m.id === moving?.data?.member_id));
    const [calls, shifts] = await Promise.all([readCalls(first, last, pilotId, viewer.pilot?.operator), readShifts(eligible.map(m => m.id), week.toISODate()!, to.toISODate()!)]);
    const availability = await Promise.all(eligible.map(async member => {
      const host = hosts.get(member.id);
      let busy: Interval[] | null = null;
      if (host?.google_refresh_secret && host.google_calendar_id) {
        try { busy = await googleBusy(await accessToken(member.id, host.google_refresh_secret), first, last, host.google_busy_calendar_ids); }
        catch { /* An unknown calendar is never offered as free. */ }
      }
      const memberShifts = shifts.filter(s => s.member_id === member.id);
      const booked = intervals(calls.filter(c => c.member_id === member.id));
      const free: string[] = [];
      for (let d = 0; d < 7; d++) for (let i = 0; i < 22; i++) {
        const time = week.plus({ days: d }).set({ hour: 9 + Math.floor(i / 2), minute: i % 2 * 30 }).toUTC().toISO()!;
        if (isVideoSlotFree(time, memberShifts, booked, busy)) free.push(time);
      }
      return { memberId: member.id, verified: busy !== null, free };
    }));
    const ids = [...new Set(calls.flatMap(c => c.owner_request_id ? [c.owner_request_id] : []))];
    const names = ids.length && (viewer.isSuperAdmin || hasAdminPermission(viewer.permissions, "leads"))
      ? await db.from("owner_contacts").select("owner_request_id,first_name,last_name").in("owner_request_id", ids) : null;
    if (names?.error) throw names.error;
    return json({ roster, viewer: viewerInfo, calls: calls.map(publicCall), availability, names: names?.data ?? [] });
  } catch (error) { return adminApiErrorResponse(error); }
}

async function hostToken(memberId: string, requireEnabled: boolean) {
  const db = videoDb();
  const [host, member] = await Promise.all([
    db.from("team_video_hosts").select("*").eq("member_id", memberId).maybeSingle(),
    db.from("team_members").select("status,profile_id").eq("id", memberId).maybeSingle(),
  ]);
  if (host.error || member.error) throw host.error ?? member.error;
  const h = host.data as Host | null;
  if (requireEnabled) {
    const profile = member.data ? await db.from("profiles").select("status").eq("id", member.data.profile_id).maybeSingle() : null;
    if (profile?.error) throw profile.error;
    if (!h?.enabled || member.data?.status !== "active" || profile?.data?.status !== "active") {
      throw new AdminApiError(409, "Il membro non accetta nuove prenotazioni.");
    }
  }
  if (!h?.google_refresh_secret || !h.google_calendar_id) throw new AdminApiError(409, "Il membro deve collegare Google Calendar.");
  try { return { token: await accessToken(memberId, h.google_refresh_secret), calendar: h.google_calendar_id, busyCalendars: h.google_busy_calendar_ids }; }
  catch { throw new AdminApiError(503, "Google Calendar non verificabile. Riprova o ricollega l'account."); }
}

export async function POST(request: NextRequest) {
  try {
    const viewer = await authorize(request);
    const body = await request.json().catch(() => null);
    const parsed = command.safeParse(body);
    if (!parsed.success) throw new AdminApiError(400, body?.action === "create-manual"
      ? "Controlla nome, cognome, email, telefono e orario della videochiamata." : "Dati della videochiamata non validi.");
    const input = parsed.data;
    const db = videoDb();
    const pilotId = viewer.pilot ? await pilotMemberId(viewer.pilot.member) : undefined;
    if (input.action === "host") {
      if (!viewer.isSuperAdmin) throw new AdminApiError(403, "Ruolo Super Admin richiesto.");
      if (pilotId && input.memberId !== pilotId) throw new AdminApiError(403, "Membro escluso dal pilota.");
      const member = await db.from("team_members").select("status").eq("id", input.memberId).maybeSingle();
      if (member.error) throw member.error;
      if (!member.data || (input.enabled && member.data.status !== "active")) throw new AdminApiError(409, "Membro non disponibile.");
      const result = await db.from("team_video_hosts").upsert({ member_id: input.memberId, enabled: input.enabled });
      if (result.error) throw result.error;
      return json({ ok: true });
    }
    let existing: VideoCall | null = null;
    if (input.action !== "create" && input.action !== "create-manual") {
      let existingQuery = db.from("team_video_calls").select("*").eq("id", input.id);
      if (viewer.pilot && pilotId) existingQuery = existingQuery.eq("member_id", pilotId).is("owner_request_id", null).eq("guest_email", viewer.pilot.operator);
      const row = await existingQuery.maybeSingle();
      if (row.error) throw row.error;
      existing = row.data as VideoCall | null;
      if (!existing) throw new AdminApiError(404, "Videochiamata non trovata.");
      const states = input.action === "retry" ? ["creating", "moving", "cancelling"]
        : input.action === "cancel" ? ["confirmed", "creating"] : ["confirmed"];
      if (!states.includes(existing.status) || existing.updated_at !== input.updatedAt ||
          (existing.lease_until && Date.parse(existing.lease_until) > Date.now())) {
        throw new AdminApiError(409, "Videochiamata gia modificata o in aggiornamento. Ricarica la settimana.");
      }
    }
    const creating = input.action === "create" || input.action === "create-manual";
    const newLeadId = input.action === "create" && !viewer.pilot ? input.leadId : null;
    if (newLeadId && (await leadStage(db, newLeadId))?.status === "to_verify") {
      if (!viewer.isSuperAdmin && !hasAdminPermission(viewer.permissions, "leads", "write")) {
        throw new AdminApiError(403, "Serve il permesso di gestione Lead per prenotare dalla pipeline.");
      }
      await findVideoStage(db);
    }
    const memberId = creating ? input.memberId : existing!.member_id;
    if (!memberId) throw new AdminApiError(409, "Il membro associato non esiste piu.");
    if (pilotId && memberId !== pilotId) throw new AdminApiError(403, "Membro escluso dal pilota.");
    const connection = await hostToken(memberId, creating);
    const startsAt = creating || input.action === "move" ? input.startsAt : null;
    if (startsAt) {
      const date = DateTime.fromISO(startsAt, { zone: TEAM_TIME_ZONE });
      if (date.diffNow("days").days > 365) throw new AdminApiError(400, "Data troppo lontana.");
      const from = date.toUTC().toISO()!;
      const to = slotEnd(from);
      const [shifts, calls, busy] = await Promise.all([
        readShifts([memberId], date.toISODate()!, date.plus({ days: 1 }).toISODate()!),
        readCalls(from, to, memberId),
        googleBusy(connection.token, from, to, connection.busyCalendars).catch(() => null),
      ]);
      if (!isVideoSlotFree(from, shifts, intervals(calls.filter(c => c.id !== existing?.id)), busy)) {
        throw new AdminApiError(409, "Lo slot non e piu disponibile o Google non risponde.");
      }
    }
    const now = new Date();
    const stamp = { updated_at: now.toISOString(), updated_by: viewer.profile.id, lease_until: new Date(now.getTime() + 60_000).toISOString() };
    let reservation;
    if (creating) {
      const ownerId = newLeadId;
      const contact = ownerId ? await db.from("owner_contacts").select("email").eq("owner_request_id", ownerId).maybeSingle() : null;
      if (contact?.error) throw contact.error;
      const email = input.action === "create-manual" ? input.guest.email : contact?.data?.email?.trim();
      const guest = z.string().email().safeParse(viewer.pilot?.operator ?? email);
      if (!guest.success) throw new AdminApiError(422, "Lead non disponibile o senza email valida.");
      reservation = await db.from("team_video_calls").insert({
        ...stamp, id: randomUUID(), operation_id: randomUUID(), created_by: viewer.profile.id,
        member_id: memberId, owner_request_id: ownerId, guest_email: guest.data, starts_at: startsAt, status: "creating",
        ...(input.action === "create-manual" ? {
          guest_name: input.guest.firstName + " " + input.guest.lastName, guest_phone: input.guest.phone,
        } : {}),
      }).select("*").single();
    } else {
      const change = input.action === "retry" ? {} : input.action === "move"
        ? { status: "moving", next_starts_at: startsAt, operation_id: randomUUID() }
        : { status: "cancelling", next_starts_at: null, operation_id: randomUUID() };
      reservation = await db.from("team_video_calls").update({ ...stamp, ...change }).eq("id", input.id)
        .eq("updated_at", input.updatedAt).select("*").maybeSingle();
    }
    if (["23P01", "23505"].includes(reservation.error?.code ?? "")) throw new AdminApiError(409, "Slot gia prenotato per il membro o per il lead.");
    if (reservation.error) throw reservation.error;
    if (!reservation.data) throw new AdminApiError(409, "Videochiamata gia aggiornata da un collega.");
    const row = reservation.data as VideoCall;
    const locked = () => db.from("team_video_calls").update({ lease_until: null }).eq("id", row.id).eq("updated_at", row.updated_at);
    try {
      const meet = await syncGoogleEvent(connection.token, connection.calendar, row);
      if (row.status === "creating" && row.owner_request_id && !viewer.pilot) {
        const lead = await leadStage(db, row.owner_request_id);
        if (lead?.status === "to_verify") {
          const stageId = await findVideoStage(db);
          if (lead.review_pipeline_stage_id !== stageId) {
            const moved = await db.rpc("move_owner_request_review_pipeline_stage", {
              p_owner_request_id: row.owner_request_id, p_stage_id: stageId, p_actor_profile_id: row.created_by ?? viewer.profile.id,
            });
            if (moved.error) throw moved.error;
          }
        }
      }
      const saved = await db.from("team_video_calls").update({
        status: row.status === "cancelling" ? "cancelled" : "confirmed", starts_at: row.next_starts_at ?? row.starts_at,
        next_starts_at: null, meet_url: meet, lease_until: null, updated_at: new Date().toISOString(),
      }).eq("id", row.id).eq("updated_at", row.updated_at).select("*").maybeSingle();
      if (saved.error || !saved.data) throw new Error("Sincronizzazione da verificare.");
      return json({ call: publicCall(saved.data as VideoCall) });
    } catch {
      await locked();
      return json({ pending: true, call: publicCall(row) }, 202);
    }
  } catch (error) { return adminApiErrorResponse(error); }
}
