import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import * as crypto from "node:crypto";
import test from "node:test";
import ts from "typescript";

async function loadGoogle(fetch, signal = AbortSignal) {
  const context = createContext({ URL, URLSearchParams, Buffer, fetch, AbortSignal: signal, setTimeout, process: { env: {
    VIDEO_GOOGLE_CLIENT_ID: "demo", VIDEO_GOOGLE_CLIENT_SECRET: "demo", VIDEO_GOOGLE_ORIGIN: "https://example.invalid",
    VIDEO_GOOGLE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  } } });
  const file = await readFile(new URL("../src/lib/video-calls/google.ts", import.meta.url), "utf8");
  const script = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const esm = new SourceTextModule(script, { context });
  const stub = {
    "server-only": {},
    "node:crypto": crypto,
    "@/lib/admin/auth": { AdminApiError: Error },
    "./slots": { slotEnd: start => new Date(Date.parse(start) + 1_800_000).toISOString() },
  };
  await esm.link(specifier => {
    const exports = stub[specifier];
    assert.ok(exports, specifier);
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
  });
  await esm.evaluate();
  return esm.namespace;
}

const call = {
  id: "3ab23304-5bc5-412a-84b4-9f7d26801646", operation_id: "demo-operation", status: "creating",
  starts_at: "2026-12-01T10:00:00.000Z", next_starts_at: null, guest_email: "guest@example.invalid",
};
const meet = "https://meet.google.com/demo-test";

test("create waits for Meet, invites once, then reschedules and cancels the same Google event", async () => {
  const requests = [];
  let event = null;
  const g = await loadGoogle(async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url, method: init.method, body });
    if (init.method === "GET") return event ? Response.json(event) : new Response(null, { status: 404 });
    if (init.method === "POST") {
      assert.equal(body.attendees, undefined);
      assert.equal(body.id, call.id.replaceAll("-", ""));
      event = { start: body.start, end: body.end };
      return Response.json(event);
    }
    if (init.method === "PATCH") {
      assert.match(url, /sendUpdates=all/);
      event = { ...event, ...body };
      return Response.json(event);
    }
    event = null;
    return new Response(null, { status: 204 });
  });
  await assert.rejects(g.syncGoogleEvent("token", "secondary", call), /Meet non disponibile/);
  assert.equal(requests.filter(r => r.method === "PATCH").length, 0);
  event.hangoutLink = meet;
  assert.equal(await g.syncGoogleEvent("token", "secondary", call), meet);
  assert.equal(await g.syncGoogleEvent("token", "secondary", call), meet);
  assert.equal(requests.filter(r => r.method === "POST").length, 1);
  assert.equal(requests.filter(r => r.method === "PATCH").length, 1);
  assert.equal(await g.syncGoogleEvent("token", "secondary", { ...call, status: "moving", next_starts_at: "2026-12-01T11:00:00Z" }), meet);
  assert.equal(event.start.dateTime, "2026-12-01T11:00:00Z");
  assert.equal(await g.syncGoogleEvent("token", "secondary", { ...call, status: "cancelling" }), null);
  assert.equal(requests.at(-1).method, "DELETE");
  assert.match(requests.at(-1).url, /sendUpdates=all/);
});

test("FreeBusy reads no personal events, detects per-calendar errors, and tokens are bound to each member", async () => {
  let blocked = false;
  const g = await loadGoogle(async (url, init) => {
    assert.match(url, /\/freeBusy$/);
    assert.deepEqual(JSON.parse(init.body).items, [{ id: "primary" }]);
    return Response.json({ calendars: { primary: blocked ? { errors: [{ reason: "notFound" }] } :
      { busy: [{ start: call.starts_at, end: "2026-12-01T10:30:00Z" }] } } });
  });
  assert.equal((await g.googleBusy("token", call.starts_at, "2026-12-02T10:00:00Z")).length, 1);
  blocked = true;
  await assert.rejects(g.googleBusy("token", call.starts_at, "2026-12-02T10:00:00Z"), /non verificabile/);
  const sealed = g.seal("refresh-private", "member-a");
  assert.equal(g.open(sealed, "member-a"), "refresh-private");
  assert.throws(() => g.open(sealed, "member-b"));
});

test("OAuth distinguishes wrong credentials without surfacing Google's response; Meet metadata is optional", async () => {
  const g = await loadGoogle(async url => {
    if (url.includes("oauth2.googleapis.com")) return Response.json({ error: "invalid_client", error_description: "do not log response" }, { status: 401 });
    if (url.endsWith("/unsupported")) return Response.json({ id: "unsupported", conferenceProperties: { allowedConferenceSolutionTypes: [] } });
    return Response.json({ id: "secondary" });
  });
  await assert.rejects(g.oauthToken({ code: "demo" }), error =>
    error.status === 401 && error.oauthCode === "invalid_client" && !error.message.includes("do not log"));
  const created = await g.videoGoogleCalendar("token");
  assert.equal(created.id, "secondary");
  assert.equal(created.meetUnsupported, false);
  assert.equal((await g.videoGoogleCalendar("token", "unsupported")).meetUnsupported, true);
});

test("calendar creation gets a longer deadline without retrying an ambiguous POST", async () => {
  const deadlines = [];
  const methods = [];
  const g = await loadGoogle(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "POST") throw Object.assign(new Error("private provider details"), { name: "TimeoutError" });
    return Response.json({ id: "secondary" });
  }, { timeout: ms => { deadlines.push(ms); return AbortSignal.timeout(ms); } });

  await assert.rejects(g.videoGoogleCalendar("token"), error =>
    error.reason === "timeout" && !error.message.includes("private provider details"));
  assert.equal((await g.videoGoogleCalendar("token", "secondary")).id, "secondary");
  assert.deepEqual(methods, ["POST", "GET"]);
  assert.deepEqual(deadlines, [20_000, 6000]);
});

test("calendar creation distinguishes missing IDs from Google HTTP failures", async () => {
  let response = new Response(null, { status: 204 });
  const g = await loadGoogle(async () => response);
  await assert.rejects(g.videoGoogleCalendar("token"), { reason: "invalid-response" });
  response = Response.json({ error: "private details" }, { status: 403 });
  await assert.rejects(g.videoGoogleCalendar("token"), error =>
    error.status === 403 && !error.message.includes("private details"));
});

test("calendar list loads later pages and excludes the calendar used to write video calls", async () => {
  const g = await loadGoogle(async (url, init) => {
    const request = new URL(url);
    assert.match(request.pathname, /\/calendarList$/);
    assert.equal(init.method, "GET");
    if (request.searchParams.get("pageToken") === "next") {
      return Response.json({ items: [{ id: "secondary", summaryOverride: "Lavoro" }] });
    }
    return Response.json({ nextPageToken: "next", items: [
      { id: "personal", primary: true, summary: "Personale" },
      { id: "video-calendar", summary: "Videochiamate Lead Host" },
    ] });
  });
  assert.deepEqual(Array.from(await g.listGoogleCalendars("token", "video-calendar"), c => c.id), ["primary", "secondary"]);
});

test("FreeBusy merges selected calendars, without claiming availability for a missing or denied calendar", async () => {
  let secondary = { busy: [{ start: call.starts_at, end: "2026-12-01T10:30:00Z" }] };
  const g = await loadGoogle(async (url, init) => {
    assert.match(url, /\/freeBusy$/);
    assert.deepEqual(JSON.parse(init.body).items, [{ id: "primary" }, { id: "secondary" }]);
    return Response.json({ calendars: { "resolved-primary": { busy: [] }, secondary } });
  });
  const check = () => g.googleBusy("token", call.starts_at, "2026-12-02T10:00:00Z", ["primary", "secondary"]);
  assert.equal((await check()).length, 1);
  secondary = undefined;
  await assert.rejects(check(), /non verificabile/);
  secondary = { errors: [{ reason: "notFound" }] };
  await assert.rejects(check(), /non verificabile/);
});
