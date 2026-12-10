"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DateTime } from "luxon";
import { CalendarDays, ChevronLeft, ChevronRight, Copy, RefreshCw, Video } from "lucide-react";
import { TEAM_TIME_ZONE } from "@/lib/team-calendar";
import { confirmedVideoBookingStyle } from "@/lib/video-calls/presentation";
import { createPublicSupabaseClient } from "@/lib/supabase/client";

const today = () => DateTime.now().setZone(TEAM_TIME_ZONE).setLocale("it");
const format = (s: string) => DateTime.fromISO(s, { zone: TEAM_TIME_ZONE }).setLocale("it").toFormat("ccc d LLL, HH:mm");
const button = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-ink hover:border-emerald-500 disabled:opacity-50";
const availableStyle = "border border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100";
const bookingStyle = (confirmed: boolean) => confirmed
  ? confirmedVideoBookingStyle
  : "bg-amber-100 text-amber-950";
const bookingLabel = (confirmed: boolean) => confirmed ? "Prenotata" : "Da confermare";
type Person = { id: string; name: string; active: boolean; enabled: boolean; connected: boolean };
type Call = { id: string; owner_request_id: string | null; member_id: string | null; guest_name?: string | null;
  guest_email?: string; guest_phone?: string | null; status: string; meet_url: string | null; starts_at: string; next_starts_at: string | null; updated_at: string };
const emptyGuest = { firstName: "", lastName: "", email: "", phone: "" };
type Slot = { memberId: string; startsAt: string };
type AppointmentCommand = ({ action: "create"; leadId: string } & Slot)
  | ({ action: "create-manual"; guest: typeof emptyGuest } & Slot)
  | { action: "move"; id: string; startsAt: string; updatedAt: string }
  | { action: "cancel" | "retry"; id: string; updatedAt: string };
type Lead = { owner_request_id: string; first_name: string | null; last_name: string | null };
type Schedule = {
  roster: Person[]; calls: Call[]; availability: { memberId: string; verified: boolean; free: string[] }[];
  viewer: { memberId: string | null; connected: boolean; canConnectGoogle: boolean }; names: Lead[];
};
const nameOf = (lead?: Lead) => [lead?.first_name, lead?.last_name].filter(Boolean).join(" ");
const connectGoogle = () => window.location.assign("/api/admin/video-calls/google/connect");
const googleConnectionErrors = new Map([
  ["account", "Ricollega lo stesso account Google e verifica che non sia gia collegato a un collega."],
  ["pilot-account", "Seleziona l'account Google indicato per il collaudo."],
  ["permission", "Permessi Google incompleti: ricollega il calendario e autorizza entrambe le voci di Google Calendar."],
  ["offline", "Google non ha mantenuto l'autorizzazione. Ricollega il calendario dalla stessa scheda."],
  ["state", "La richiesta di collegamento non e piu valida. Riprova dalla stessa scheda in cui hai aperto Lead Host."],
  ["client", "Google ha rifiutato la configurazione OAuth. L'amministratore deve verificare le credenziali su Vercel."],
  ["token", "Google non ha confermato il collegamento. Riprova dalla stessa scheda."],
  ["config", "Configurazione del collegamento Google non disponibile. Contatta l'amministratore."],
  ["identity", "Google non ha confermato l'identita dell'account selezionato."],
  ["availability", "Google non ha consentito la verifica delle fasce occupate del calendario principale."],
  ["calendar", "Google non ha completato la creazione o la verifica del calendario Lead Host."],
  ["calendar-permission", "L'accesso alla lista dei calendari non e stato autorizzato."],
  ["not-bookable", "Il collegamento Google e riservato ai membri abilitati alle videochiamate."],
  ["calendar-unconfirmed", "Google non ha confermato il calendario. Prima di riprovare, controlla se Videochiamate Lead Host compare nella lista dei tuoi calendari Google. Se compare, avvisa Lead Host per evitare duplicati."],
  ["storage", "Lead Host non ha potuto salvare il collegamento. Contatta l'amministratore prima di riprovare."],
  ["meet", "Google Meet non risulta disponibile sul calendario Lead Host di questo account."],
  ["error", "Collegamento Google non completato."],
]);
const demoLead = "3ab23304-5bc5-412a-84b4-9f7d26801646";
const demoRoster = ["Anna Demo", "Luca Demo", "Sara Demo"].map((name, i) => ({
  id: `demo-member-${i}`, name, enabled: true, connected: false, active: true,
}));

function demoSchedule(date: string, calls: Call[]): Schedule {
  const week = DateTime.fromISO(date, { zone: TEAM_TIME_ZONE });
  const availability = demoRoster.map((member, index) => {
    const free: string[] = [];
    for (let day = 0; day < 7; day++) {
      for (let n = 0; n < 8; n++) {
        const time = week.plus({ days: day }).set({ hour: 9 + (index + day) % 4 + Math.floor(n / 2), minute: n % 2 * 30 });
        if (!calls.some(call => call.member_id === member.id &&
          Date.parse(call.starts_at) === time.toMillis())) free.push(time.toUTC().toISO()!);
      }
    }
    return { memberId: member.id, free, verified: true };
  });
  const end = week.plus({ days: 7 }).toMillis();
  return {
    roster: demoRoster, availability, viewer: { memberId: null, connected: false, canConnectGoogle: false },
    calls: calls.filter(call => Date.parse(call.starts_at) >= week.toMillis() && Date.parse(call.starts_at) < end),
    names: [{ owner_request_id: demoLead, first_name: "Proprietario", last_name: "di esempio" }],
  };
}

function useVideoApi() {
  const supabase = useMemo(() => createPublicSupabaseClient(), []);
  return useCallback(async (query: string, body?: object, signal?: AbortSignal) => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("Sessione non disponibile. Accedi di nuovo.");
    const response = await fetch("/api/admin/video-calls" + query, {
      method: body ? "POST" : "GET", signal, cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Videochiamate non disponibili.");
    return result;
  }, [supabase]);
}

type GoogleCalendarChoice = { id: string; name: string; primary: boolean };
type GoogleCalendarSettings = { calendars?: GoogleCalendarChoice[]; selected: string[]; needsConsent?: boolean };

async function calendarPreferences(signal?: AbortSignal, ids?: string[]): Promise<GoogleCalendarSettings> {
  const response = await fetch("/api/admin/video-calls/google/calendars", {
    cache: "no-store", signal, method: ids ? "POST" : "GET",
    headers: ids ? { "Content-Type": "application/json", "X-LeadHost-Video": "1" } : undefined,
    body: ids ? JSON.stringify({ ids }) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? "Impostazioni Google non disponibili.");
  return data;
}

function GoogleCalendarPreferences({ onSaved }: { onSaved: () => void }) {
  const [settings, setSettings] = useState<GoogleCalendarSettings | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    calendarPreferences(controller.signal).then(result => {
      setSettings(result);
      setIds(result.selected);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [revision]);

  const calendars = settings?.calendars ?? [];
  const availableIds = new Set(calendars.map(c => c.id));
  const chosen = ids.filter(id => availableIds.has(id));
  const missing = (settings?.selected ?? []).some(id => !availableIds.has(id));
  async function save() {
    setSaving(true); setError(""); setSaved(false);
    try {
      const result = await calendarPreferences(undefined, chosen);
      setSettings(result);
      setIds(result.selected);
      if (!result.needsConsent) { setSaved(true); onSaved(); }
    } catch (error) { setError((error as Error).message); }
    finally { setSaving(false); }
  }
  return <section aria-label="Calendari da controllare" className="grid gap-3 border-y border-slate-200 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-bold text-ink">Calendari da controllare</h2>
      <button type="button" className={button} title="Aggiorna elenco calendari" aria-label="Aggiorna elenco calendari" disabled={saving}
        onClick={() => { setSettings(null); setError(""); setSaved(false); refresh(n => n + 1); }}><RefreshCw size={16} /></button>
    </div>
    {!settings && !error && <p role="status" className="text-sm text-slate-600">Caricamento calendari...</p>}
    {settings?.needsConsent && <div>
      <button type="button" className={button} onClick={() => window.location.assign("/api/admin/video-calls/google/connect?calendars=1")}>
        Autorizza elenco calendari Google
      </button>
    </div>}
    {settings?.calendars && <>
      {missing && <p role="status" className="text-sm text-amber-800">Uno o piu calendari selezionati non sono piu nell&apos;elenco. Controlla e salva la nuova selezione.</p>}
      <fieldset disabled={saving} className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Seleziona i calendari che bloccano gli slot</legend>
        {calendars.map(calendar => <label key={calendar.id} className="flex min-h-11 min-w-0 items-center gap-3 rounded-md border border-slate-200 px-3 py-2 text-sm text-ink">
          <input type="checkbox" className="size-4 shrink-0 accent-emerald-700" checked={chosen.includes(calendar.id)}
            disabled={chosen.length >= 20 && !chosen.includes(calendar.id)} onChange={event => {
              const checked = event.target.checked;
              setSaved(false);
              setIds(current => checked ? [...current, calendar.id] : current.filter(id => id !== calendar.id));
            }} />
          <span className="min-w-0 break-words">{calendar.name}{calendar.primary && <span className="block text-xs text-slate-600">Principale</span>}</span>
        </label>)}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={button} onClick={save} disabled={!chosen.length || saving}>{saving ? "Salvataggio..." : "Salva calendari"}</button>
        {saved && <p role="status" className="text-sm text-emerald-800">Calendari aggiornati.</p>}
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}

export function LeadVideoCall({ leadId }: { leadId: string }) {
  const api = useVideoApi();
  const [detail, setDetail] = useState<{ call: Call | null; member?: string }>();
  const [error, setError] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api("?lead=" + encodeURIComponent(leadId), undefined, controller.signal).then(setDetail)
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [api, leadId]);
  const call = detail?.call;
  const active = call && call.status !== "cancelled";
  const week = active ? `&day=${DateTime.fromISO(call.starts_at, { zone: TEAM_TIME_ZONE }).toISODate()}` : "";
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex items-center gap-2">
      <a className="btn btn-primary min-w-0 flex-1 text-center sm:flex-none" href={`/admin/videochiamate?lead=${leadId}${week}`}><Video size={16} className="shrink-0" aria-hidden="true" />{active ? "Gestisci videochiamata" : "Fissa videochiamata"}</a>
      <button className={`${button} size-12 shrink-0`} type="button" aria-label="Copia ID lead" title="Copia ID lead" onClick={async () => {
        try { await navigator.clipboard.writeText(leadId); setCopyStatus("ID lead copiato."); }
        catch { setCopyStatus("Copia non disponibile."); }
      }}><Copy size={16} aria-hidden="true" /></button>
    </div>
    {copyStatus && <span role="status" className="text-sm text-muted">{copyStatus}</span>}
    {call && <span className="text-sm text-muted">{format(call.starts_at)} · {detail?.member || "Team"}{call.status === "cancelled" ? " · Annullata" : call.status !== "confirmed" ? " · Sincronizzazione in sospeso" : ""}</span>}
    {call?.status === "confirmed" && call.meet_url?.startsWith("https://meet.google.com/") && <a className={button} href={call.meet_url} target="_blank" rel="noreferrer">Meet</a>}
    {error && <span className="text-sm text-muted">Stato appuntamento non disponibile.</span>}
  </div>;
}

export function VideoHostSetting({ memberId, active }: { memberId: string; active: boolean }) {
  const api = useVideoApi();
  const [person, setPerson] = useState<Person>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api("?settings=1", undefined, controller.signal).then(result =>
      setPerson((result.roster as Person[]).find(m => m.id === memberId)),
    ).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [api, memberId]);
  return <div className="rounded-lg border border-slate-200 p-4">
    <label className="flex items-center gap-3 text-sm font-semibold text-ink">
      <input type="checkbox" className="size-4 accent-emerald-700" checked={person?.enabled ?? false}
        disabled={!person || saving || (!active && !person.enabled)} onChange={async event => {
          const enabled = event.target.checked;
          setSaving(true); setError("");
          try { await api("", { action: "host", memberId, enabled }); setPerson({ ...person!, enabled }); }
          catch (e) { setError((e as Error).message); } finally { setSaving(false); }
        }} />
      Prenotabile per videochiamate
    </label>
    <p className="mt-2 text-sm text-muted">{person ? (person.connected ? "Google Calendar collegato" : "Google Calendar non collegato") : "Caricamento impostazione..."}</p>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </div>;
}

export function TeamVideoCalendar({ initialLead, initialDay, canSearch, googleResult, demo = false, pilot = false }: { initialLead?: string; initialDay?: string; canSearch: boolean; googleResult?: string; demo?: boolean; pilot?: boolean }) {
  const api = useVideoApi();
  const day = initialDay ? DateTime.fromISO(initialDay, { zone: TEAM_TIME_ZONE }).setLocale("it") : today();
  const [week, setWeek] = useState(() => day.startOf("week"));
  const [dayIndex, setDayIndex] = useState(() => day.weekday - 1);
  const [view, setView] = useState<"week" | "day">("week");
  const [liveSchedule, setSchedule] = useState<Schedule | null>(null);
  const [demoCalls, setDemoCalls] = useState<Call[]>([]);
  const [version, reload] = useState(0);
  const [lead, setLead] = useState(demo || pilot ? demoLead : initialLead ?? "");
  const [leadVerification, setLeadVerification] = useState<{ id: string; inPipeline: boolean; verified: boolean } | null>(null);
  const [manual, setManual] = useState(false);
  const [guest, setGuest] = useState(emptyGuest);
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<Lead[]>([]);
  const [searchError, setSearchError] = useState("");
  const [memberFilter, setMemberFilter] = useState("");
  const [selected, setSelected] = useState<Slot | null>(null);
  const [moving, setMoving] = useState<Call | null>(null);
  const [feedback, setFeedback] = useState(googleResult === "connected" ? "Google Calendar collegato." : "");
  const [error, setError] = useState(() => googleConnectionErrors.get(googleResult ?? "") ?? "");
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [calendarSettingsOpen, setCalendarSettingsOpen] = useState(googleResult === "calendars-connected");
  const manualForm = useRef<HTMLFormElement>(null);
  const date = week.toISODate()!;
  const days = Array.from({ length: 7 }, (_, i) => week.plus({ days: i }));
  const schedule = demo ? demoSchedule(date, demoCalls) : liveSchedule;
  const visibleCalls = (schedule?.calls ?? []).filter(call => view === "week" ||
    [call.starts_at, call.next_starts_at].some(time => time &&
      DateTime.fromISO(time, { zone: TEAM_TIME_ZONE }).toISODate() === days[dayIndex].toISODate()));
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    api(`?week=${date}${moving ? `&moving=${moving.id}` : ""}`, undefined, controller.signal)
      .then(data => { setSchedule(data); setLoadError(""); })
      .catch(e => { if (!controller.signal.aborted) setLoadError(e.message); });
    return () => controller.abort();
  }, [api, date, version, moving, demo]);
  useEffect(() => {
    if (demo || manual || !canSearch || search.trim().length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api("?leadSearch=" + encodeURIComponent(search), undefined, controller.signal)
        .then(result => { setMatches(result.leads); setSearchError(""); })
        .catch(e => { if (!controller.signal.aborted) setSearchError(e.message); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, canSearch, search, demo, manual]);
  useEffect(() => {
    if (selected && manual && !moving) manualForm.current?.scrollIntoView({ block: "nearest" });
  }, [selected, manual, moving]);
  useEffect(() => {
    if (demo || pilot || manual || moving || !selected || !canSearch || !lead) return;
    const controller = new AbortController();
    api("?lead=" + encodeURIComponent(lead), undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setLeadVerification({ id: lead, inPipeline: result.inPipeline, verified: result.verified });
    }).catch(() => { /* Keep the pre-booking reminder when verification cannot be loaded. */ });
    return () => controller.abort();
  }, [api, canSearch, demo, lead, manual, moving, pilot, selected]);

  const people = new Map((schedule?.roster ?? []).map(m => [m.id, m]));
  const names = new Map((schedule?.names ?? []).map(l => [l.owner_request_id, nameOf(l)]));
  const unresolved = (schedule?.availability ?? []).filter(a => !a.verified).map(a => people.get(a.memberId)?.name);
  const slots = new Map<string, string[]>();
  const booked = new Map<string, Call[]>();
  for (const call of schedule?.calls ?? []) {
    if (memberFilter && memberFilter !== call.member_id) continue;
    for (const time of [call.starts_at, call.next_starts_at]) {
      if (!time) continue;
      const key = new Date(time).toISOString();
      booked.set(key, [...(booked.get(key) ?? []), call]);
    }
  }
  for (const entry of schedule?.availability ?? []) {
    if (moving ? moving.member_id !== entry.memberId : memberFilter && memberFilter !== entry.memberId) continue;
    for (const time of entry.free) slots.set(time, [...(slots.get(time) ?? []), entry.memberId]);
  }
  async function submit(body: AppointmentCommand) {
    if (demo) {
      const stamp = new Date().toISOString();
      if (body.action === "create" || body.action === "create-manual") {
        const call: Call = { id: crypto.randomUUID(), owner_request_id: body.action === "create" ? demoLead : null, member_id: body.memberId,
          ...(body.action === "create-manual" ? { guest_name: `${body.guest.firstName.trim()} ${body.guest.lastName.trim()}`,
            guest_email: body.guest.email.trim(), guest_phone: body.guest.phone.trim() } : {}),
          starts_at: body.startsAt, status: "confirmed", next_starts_at: null, meet_url: null, updated_at: stamp };
        setDemoCalls(items => items.some(item => item.starts_at === call.starts_at) ? items : [...items, call]);
      } else if (body.action === "move" && body.startsAt) {
        const startsAt = body.startsAt;
        setDemoCalls(items => items.some(item => item.id !== body.id && item.starts_at === startsAt)
          ? items : items.map(item => item.id === body.id ? { ...item, starts_at: startsAt, updated_at: stamp } : item));
      } else if (body.action === "cancel") {
        setDemoCalls(items => items.filter(item => item.id !== body.id));
      }
      if (body.action === "create-manual") setGuest(emptyGuest);
      setSelected(null); setMoving(null); setError(""); setFeedback("Simulazione aggiornata. Nessun invito inviato.");
      return;
    }
    setSaving(true); setError(""); setFeedback("");
    try {
      const result = await api("", body);
      if (body.action === "create-manual") setGuest(emptyGuest);
      setSelected(null); setMoving(null);
      setFeedback(result.pending ? "Sincronizzazione in sospeso. Usa Riprova sull'appuntamento." : "Calendario aggiornato.");
      reload(n => n + 1);
    } catch (e) { setError((e as Error).message); reload(n => n + 1); }
    finally { setSaving(false); }
  }
  function navigate(offset: number) {
    setSchedule(null); setSelected(null); setLoadError(""); setWeek(week.plus({ weeks: offset }));
  }
  function renderDay(i: number) {
    return <div className={`min-w-0 ${view === "week" ? "row-span-[23] grid grid-rows-subgrid" : ""}`} key={i}>
      <h2 className="border-b border-slate-200 bg-slate-50 p-2 text-center text-sm font-bold text-ink">{days[i].toFormat("ccc d LLL")}</h2>
      {Array.from({ length: 22 }, (_, n) => {
        const time = days[i].set({ hour: 9 + Math.floor(n / 2), minute: n % 2 * 30 });
        const free = slots.get(time.toUTC().toISO()!) ?? [];
        return <div className="min-h-16 border-b border-slate-200 p-1.5" key={n}>
          <div className="text-xs font-medium text-slate-600">{time.toFormat("HH:mm")}</div>
          <div className="mt-1 flex flex-wrap gap-1">{free.map(id =>
            <button type="button" className={`min-h-9 min-w-0 max-w-full break-words rounded-md px-2 py-1 text-left text-xs font-semibold ${availableStyle}`}
              onClick={() => { setError(""); setSelected({ memberId: id, startsAt: time.toUTC().toISO()! }); }} key={id}>{people.get(id)?.name}</button>,
          )}</div>
          {booked.get(time.toUTC().toISO()!)?.map(call => <a key={call.id} href={`#call-${call.id}`}
            className={`mt-1 flex min-h-9 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold hover:underline ${bookingStyle(call.status === "confirmed")}`}>
            <Video size={13} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{people.get(call.member_id ?? "")?.name ?? "Team"}<br />{bookingLabel(call.status === "confirmed")}</span>
          </a>)}
        </div>;
      })}
    </div>;
  }

  return <div className="grid gap-5">
    {demo && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      <strong>Modalità dimostrativa.</strong> Gli slot e i nominativi sono fittizi. Nessun appuntamento viene salvato o inviato a Google.
    </p>}
    {pilot && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      <strong>Collaudo Google Calendar.</strong> Gli inviti vengono inviati solo alla casella di prova. Nessun lead reale viene coinvolto.
    </p>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} aria-label="Settimana precedente" title="Settimana precedente" onClick={() => navigate(-1)}><ChevronLeft size={17} /></button>
        <button type="button" className={button} aria-label="Settimana successiva" title="Settimana successiva" onClick={() => navigate(1)}><ChevronRight size={17} /></button>
        <span className="flex items-center gap-2 text-sm font-bold text-ink"><CalendarDays size={17} />{week.toFormat("d LLL yyyy")} - {days[6].toFormat("d LLL yyyy")}</span>
        <button type="button" className={button} aria-label="Aggiorna disponibilita" title="Aggiorna disponibilita" onClick={() => reload(n => n + 1)}><RefreshCw size={16} /></button>
      </div>
      <div role="group" aria-label="Vista calendario" className="inline-flex gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
        {([["week", "Settimana"], ["day", "Giorno"]] as const).map(([mode, label]) =>
          <button type="button" key={mode} aria-pressed={view === mode}
            className={`min-h-10 rounded-md px-3 text-sm font-semibold ${view === mode ? "bg-green text-white" : "text-slate-700 hover:bg-white"}`}
            onClick={() => setView(mode)}>{label}</button>,
        )}
      </div>
      {schedule?.viewer.memberId && (schedule.viewer.connected ?
        <div className="flex flex-wrap gap-2">
          {schedule.viewer.canConnectGoogle && <>
            <button type="button" className={button} aria-expanded={calendarSettingsOpen} onClick={() => setCalendarSettingsOpen(open => !open)}>Calendari da controllare</button>
            <button type="button" className={button} onClick={connectGoogle}>Ricollega Google</button>
          </>}
          <button type="button" className={button} onClick={async () => {
            if (!window.confirm("Scollegare Google? Gli appuntamenti gia creati non verranno cancellati.")) return;
            try {
              const response = await fetch("/api/admin/video-calls/google/disconnect", { method: "POST", headers: { "X-LeadHost-Video": "1" } });
              if (!response.ok) throw new Error("Collegamento Google non aggiornato.");
              setCalendarSettingsOpen(false);
              setFeedback("Google Calendar scollegato."); reload(n => n + 1);
            } catch (e) { setError((e as Error).message); }
          }}>Scollega Google</button></div>
        : schedule.viewer.canConnectGoogle && <button type="button" className={button} onClick={connectGoogle}>Collega Google Calendar</button>)}
    </div>
    {schedule?.viewer.canConnectGoogle && schedule.viewer.connected && calendarSettingsOpen && <GoogleCalendarPreferences onSaved={() => { setSelected(null); reload(n => n + 1); }} />}
    {feedback && <p role="status" className="text-sm font-semibold text-emerald-800">{feedback}</p>}
    {(error || loadError) && <p role="alert" className="text-sm font-semibold text-red-700">{error || loadError}</p>}
    {unresolved.length > 0 && <p className="text-sm text-amber-800">Disponibilita non verificabile: {unresolved.join(", ")}.</p>}
    <section className="grid gap-3 border-y border-slate-200 py-3">
      {!moving && <fieldset className="flex flex-wrap gap-2" disabled={saving}>
        <legend className="mb-1 text-sm font-bold text-ink">Tipo di invitato</legend>
        {([["lead", demo || pilot ? "Proprietario di esempio" : "Lead esistente"], ["manual", "Invitato manuale"]] as const).map(([mode, label]) =>
          <label key={mode} className={`${button} cursor-pointer ${manual === (mode === "manual") ? "ring-1 ring-emerald-500" : ""}`}>
            <input type="radio" name="video-guest-type" className="accent-emerald-700" checked={manual === (mode === "manual")}
              onChange={() => { setManual(mode === "manual"); setSearchError(""); setError(""); }} />
            {label}
          </label>,
        )}
      </fieldset>}
      <div className="flex flex-wrap items-end gap-3">
        {!manual && !moving && !initialLead && !demo && !pilot && <label className="grid min-w-48 flex-1 gap-1 text-sm font-semibold">
          {canSearch ? "Cerca proprietario" : "ID lead"}
          <input className="form-input" value={canSearch ? search : lead} onChange={e => {
            if (canSearch) { setSearch(e.target.value); setMatches([]); setLead(""); }
            else setLead(e.target.value.trim());
          }} />
        </label>}
        <label className="grid min-w-40 gap-1 text-sm font-semibold">Membro
          <select className="form-input" value={memberFilter} disabled={Boolean(moving)} onChange={e => setMemberFilter(e.target.value)}>
            <option value="">Tutti</option>
            {schedule?.roster.filter(m => m.active && m.enabled).map(m => <option value={m.id} key={m.id}>{m.name}</option>)}
          </select>
        </label>
      </div>
      {!manual && searchError && <p role="alert" className="text-sm text-red-700">{searchError}</p>}
      {!manual && !moving && !lead && matches.length > 0 && <div className="flex flex-wrap gap-2">{matches.map(item =>
        <button type="button" className={button} key={item.owner_request_id} onClick={() => { setLead(item.owner_request_id); setSearch(nameOf(item)); setMatches([]); }}>
          {nameOf(item) || "Lead"} · {item.owner_request_id.slice(0, 8)}
        </button>,
      )}</div>}
      {!manual && !moving && lead && <p className="text-sm text-muted">Lead: {demo || pilot ? "Proprietario di esempio" : search || lead.slice(0, 8)}</p>}
      {moving && <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">Sposta: {people.get(moving.member_id ?? "")?.name}, {format(moving.starts_at)}
        <button type="button" className={button} onClick={() => { setMoving(null); setSelected(null); }}>Esci dallo spostamento</button></div>}
    </section>
    {selected && <form ref={manualForm} aria-label="Conferma videochiamata" className={`rounded-lg border border-emerald-300 bg-white p-3 shadow-sm ${manual && !moving ? "relative sm:sticky sm:top-2 sm:z-10" : "sticky top-2 z-10"}`}
      onSubmit={event => {
        event.preventDefault();
        if (saving || (!moving && !manual && !lead)) return;
        if (moving) void submit({ action: "move", id: moving.id, startsAt: selected.startsAt, updatedAt: moving.updated_at });
        else if (manual) void submit({ action: "create-manual", guest, ...selected });
        else void submit({ action: "create", leadId: lead, ...selected });
      }}>
      <p className="text-sm font-semibold">{people.get(selected.memberId)?.name} · {format(selected.startsAt)} · 30 min</p>
      {!moving && !manual && !lead && <p className="mt-1 text-sm text-amber-800">Seleziona un lead prima di confermare.</p>}
      {!moving && !manual && !demo && !pilot && lead && leadVerification?.id === lead && leadVerification.inPipeline && !leadVerification.verified &&
        <p role="status" className="mt-2 text-sm text-amber-900">Il lead passerà in Videochiamata. Se hai già completato la verifica, confermala nella scheda prima di proseguire.</p>}
      {!moving && !manual && !demo && !pilot && canSearch && lead && leadVerification?.id !== lead &&
        <p role="status" className="mt-2 text-sm text-amber-900">Se il lead è ancora in qualifica, conferma l&apos;eventuale verifica completata prima di prenotare.</p>}
      {!moving && manual && <fieldset className="mt-2 grid gap-2 sm:grid-cols-2" disabled={saving}>
        {([["firstName", "Nome", "given-name", "text", 80], ["lastName", "Cognome", "family-name", "text", 80],
          ["email", "Email", "email", "email", 254], ["phone", "Telefono", "tel", "tel", 32]] as const).map(([key, label, autocomplete, type, maxLength]) =>
          <label key={key} className="grid min-w-0 gap-1 text-sm font-semibold">{label}
            <input className="form-input min-w-0" type={type} autoComplete={autocomplete}
              required maxLength={maxLength} value={guest[key]}
              onChange={event => setGuest(current => ({ ...current, [key]: event.target.value }))} />
          </label>,
        )}
      </fieldset>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="submit" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-green px-3 text-sm font-bold text-white disabled:opacity-50"
          disabled={saving || (!moving && (manual ? Object.values(guest).some(value => !value.trim()) : !lead))}><Video size={16} />{saving ? "Sincronizzazione..." : "Conferma"}</button>
        <button type="button" className={button} disabled={saving} onClick={() => setSelected(null)}>Chiudi</button>
      </div>
    </form>}
    {!schedule ? <p role="status" className="text-sm text-muted">{loadError ? "Settimana non caricata." : "Caricamento settimana..."}</p> : <>
      <section aria-labelledby="team-video-appointments" className="grid gap-2">
        <h2 id="team-video-appointments" className="font-bold text-ink">{view === "week" ? "Appuntamenti della settimana" : "Appuntamenti del giorno"}</h2>
        {!visibleCalls.length && <p className="text-sm text-muted">Nessun appuntamento.</p>}
        {visibleCalls.map(call => <div id={`call-${call.id}`} key={call.id} className="flex scroll-mt-24 flex-wrap items-center justify-between gap-2 border-b border-slate-200 py-2 target:bg-blue-50">
          <div className="min-w-0 text-sm">
            <span className={`mb-1 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold ${bookingStyle(call.status === "confirmed")}`}><Video size={13} aria-hidden="true" />{bookingLabel(call.status === "confirmed")}</span>
            <strong className="block break-words">{format(call.starts_at)} · {people.get(call.member_id ?? "")?.name ?? "Team"} · {call.guest_name || (pilot ? "Proprietario di esempio" : names.get(call.owner_request_id ?? "") || call.owner_request_id?.slice(0, 8) || "Lead rimosso")}</strong>
            {call.guest_name && <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
              {call.guest_email && <div className="min-w-0"><dt className="inline font-medium">Email: </dt>
                <dd className="inline break-all"><a className="underline" href={`mailto:${call.guest_email}`}>{call.guest_email}</a></dd>
              </div>}
              {call.guest_phone && <div><dt className="inline font-medium">Telefono: </dt>
                <dd className="inline"><a className="underline" href={`tel:${call.guest_phone.replace(/[^\d+]/g, "")}`}>{call.guest_phone}</a></dd>
              </div>}
            </dl>}
            {call.status !== "confirmed" && <p className="text-amber-800">{call.next_starts_at ? `Spostamento verso ${format(call.next_starts_at)}` : call.status === "cancelling" ? "Annullamento" : "Prenotazione"} in sincronizzazione</p>}
          </div>
          <div className="flex flex-wrap gap-2">{call.status === "confirmed" ? <>
            {call.meet_url?.startsWith("https://meet.google.com/") && <a className={button} href={call.meet_url} target="_blank" rel="noreferrer"><Video size={16} /> Meet</a>}
            <button className={button} type="button" disabled={saving || !call.member_id} onClick={() => { setMoving(call); setSelected(null); }}>Sposta</button>
            <button className={button} type="button" disabled={saving || !call.member_id} onClick={() => {
              if (window.confirm(demo ? "Annullare la videochiamata dimostrativa?" : "Annullare la videochiamata e aggiornare l'invito?")) void submit({ action: "cancel", id: call.id, updatedAt: call.updated_at });
            }}>Annulla</button>
          </> : <>
            <button className={button} type="button" disabled={saving} onClick={() => void submit({ action: "retry", id: call.id, updatedAt: call.updated_at })}>Riprova</button>
            {call.status === "creating" && <button className={button} type="button" disabled={saving} onClick={() => {
              if (window.confirm("Annullare la videochiamata in sospeso?")) void submit({ action: "cancel", id: call.id, updatedAt: call.updated_at });
            }}>Annulla</button>}
          </>}</div>
        </div>)}
      </section>
      {view === "day" && <div className="grid grid-cols-7 gap-1" role="group" aria-label="Giorno della settimana">
        {days.map((day, i) => <button key={i} type="button" aria-pressed={i === dayIndex}
          className={`min-h-11 rounded-md border text-xs font-semibold ${i === dayIndex ? "border-green bg-green text-white" : "border-slate-200 bg-white text-ink"}`}
          onClick={() => setDayIndex(i)}>{day.toFormat("ccc")}<br />{day.day}</button>)}
      </div>}
      <section aria-label={view === "week" ? "Disponibilità settimanale" : "Disponibilità giornaliera"}
        className="min-w-0 overflow-x-auto rounded-lg border border-slate-200"
        tabIndex={view === "week" ? 0 : undefined}>
        {view === "week" ? <div className="grid min-w-[56rem] grid-cols-7 divide-x divide-slate-200">
          {days.map((_, i) => renderDay(i))}
        </div> : renderDay(dayIndex)}
      </section>
    </>}
  </div>;
}
