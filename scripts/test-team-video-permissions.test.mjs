import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { NextRequest, NextResponse } from "next/server.js";
import { z } from "zod";
import ts from "typescript";

class AdminApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const id = "3ab23304-5bc5-412a-84b4-9f7d26801646";
const videoStage = "3ab23304-5bc5-412a-84b4-9f7d26801647";
async function route({ enabled = true, status = 200, admin = false, pilot = false, allowed = false,
  booking = false, leadStatus = "published", stageExists = true, googleFails = false, verified = false } = {}) {
  const context = createContext({ URL, Date });
  let tables = 0;
  const touched = [];
  const invited = [];
  const stages = [];
  const steps = [];
  let appointment;
  const unexpected = () => { throw Error("Unexpected Google request"); };
  function from(table) {
    tables++;
    touched.push(table);
    if (!booking) throw Error("Unexpected table access");
    const empty = { count: 0, data: [], error: null };
    let excludedStatus;
    const query = {
      select: () => query, eq: () => query, neq: (column, value) => { if (column === "status") excludedStatus = value; return query; },
      in: () => query, lt: () => query, or: () => query, limit: () => query, ilike: () => query, order: () => query,
      insert: row => { assert.equal(table, "team_video_calls"); appointment = row; return query; },
      update: fields => {
        assert.equal(table, "team_video_calls");
        if (fields.status === "confirmed") steps.push("confirmed");
        appointment = { ...appointment, ...fields };
        return query;
      },
      single: async () => ({ data: appointment, error: null }),
      maybeSingle: async () => ({ error: null, data: table === "team_video_hosts" ? {
        enabled: true, google_calendar_id: "video-calendar", google_refresh_secret: "mock-secret",
      } : table === "profiles" || table === "team_members" ? { status: "active", id, profile_id: id }
        : table === "owner_contacts" ? { email: "existing@example.invalid" }
          : table === "owner_requests" ? { status: leadStatus, review_pipeline_stage_id: stages.at(-1)?.p_stage_id ?? id }
            : table === "team_lead_verification_claims" ? verified ? { status: "confirmed" } : null
              : appointment?.status === excludedStatus ? null : appointment }),
      then: resolve => {
        if (table === "admin_lead_pipeline_stages") {
          return Promise.resolve({ data: stageExists ? [{ id: videoStage }] : [], error: null }).then(resolve);
        }
        assert.ok(table === "team_video_calls" || table === "team_calendar_entries", table);
        return Promise.resolve(empty).then(resolve);
      },
    };
    return query;
  }
  async function loadModule(path, imports) {
    const file = await readFile(new URL(path, import.meta.url), "utf8");
    const code = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod = new SourceTextModule(code, { context });
    await mod.link(name => new SyntheticModule(Object.keys(imports[name]), function () {
      for (const [k, v] of Object.entries(imports[name])) this.setExport(k, v);
    }, { context }));
    await mod.evaluate();
    return mod.namespace;
  }
  const { publicCall } = await loadModule("../src/lib/video-calls/server.ts", {
    "server-only": {}, "@/lib/admin/auth": { AdminApiError }, "@/lib/supabase/server": { createServiceSupabaseClient: unexpected },
  });
  const modules = {
    "node:crypto": { randomUUID }, luxon: { DateTime }, zod: { z }, "next/server": { NextResponse },
    "@/lib/admin/auth": {
      AdminApiError,
      adminApiErrorResponse: error => NextResponse.json({ error: error.message }, { status: error.status ?? 500 }),
      requireTeamCalendarAccess: async () => {
        if (status !== 200) throw new AdminApiError(status, "Denied");
        return { isSuperAdmin: admin, permissions: {}, profile: { id, email: allowed ? "operator@example.invalid" : "other@example.invalid" }, teamMemberId: id };
      },
    },
    "@/lib/admin/permissions": { hasAdminPermission: () => false },
    "@/lib/team-calendar": { TEAM_TIME_ZONE: "Europe/Rome" },
    "@/lib/video-calls/google": booking
      ? { accessToken: async () => "mock-token", googleBusy: async () => [], syncGoogleEvent: async (_token, _calendar, row) => {
        if (row.status === "cancelling") return null;
        if (googleFails) throw Error("Google unavailable");
        steps.push("google");
        invited.push(row.guest_email);
        return "https://meet.google.com/test";
      } }
      : { accessToken: unexpected, googleBusy: unexpected, syncGoogleEvent: unexpected },
    "@/lib/video-calls/slots": booking
      ? { isVideoSlotFree: () => true, slotEnd: time => new Date(Date.parse(time) + 1_800_000).toISOString() }
      : { isVideoSlotFree: unexpected, slotEnd: unexpected },
    "@/lib/video-calls/server": {
      assertVideoCallsEnabled: email => {
        if (!enabled && !(pilot && (email === undefined || email === "operator@example.invalid"))) throw new AdminApiError(404, "Disabled");
      },
      videoPilotFor: () => pilot ? { operator: "operator@example.invalid", member: "member@example.invalid" } : null,
      privateHeaders: {},
      publicCall,
      videoDb: () => ({ from, rpc: async (name, args) => {
        assert.equal(name, "move_owner_request_review_pipeline_stage");
        stages.push(args);
        steps.push("pipeline");
        return { data: { id }, error: null };
      } }),
    },
  };
  const api = await loadModule("../src/app/api/admin/video-calls/route.ts", modules);
  return { api, tables: () => tables, touched, invited, stages, steps, appointment: () => appointment };
}
const get = (query = "") => new NextRequest("https://example.invalid/api/admin/video-calls" + query);
const post = (body) => new NextRequest("https://example.invalid/api/admin/video-calls", { method: "POST", body: JSON.stringify(body) });

test("disabled feature, missing sessions and Property Managers never reach data", async () => {
  for (const [options, expected] of [[{ enabled: false }, 404], [{ status: 401 }, 401], [{ status: 403 }, 403]]) {
    const r = await route(options);
    assert.equal((await r.api.GET(get())).status, expected);
    assert.equal((await r.api.POST(post({ action: "cancel", id, updatedAt: "2026-12-01T10:00:00Z" }))).status, expected);
    assert.equal((await r.api.POST(post(manualBooking()))).status, expected);
    assert.equal(r.tables(), 0);
  }
});

test("team management permissions do not grant admin settings or lead-directory access", async () => {
  const r = await route();
  assert.equal((await r.api.GET(get("?leadSearch=Test"))).status, 403);
  assert.equal((await r.api.GET(get("?lead=" + id))).status, 403);
  assert.equal((await r.api.POST(post({ action: "host", memberId: id, enabled: true }))).status, 403);
  assert.equal(r.tables(), 0);
});

test("pilot rejects unlisted sessions and disallows real lead lookups even for the operator", async () => {
  const excluded = await route({ enabled: false, pilot: true });
  assert.equal((await excluded.api.GET(get())).status, 404);
  assert.equal((await excluded.api.POST(post({ action: "host", memberId: id, enabled: true }))).status, 404);
  assert.equal(excluded.tables(), 0);
  const operator = await route({ enabled: false, pilot: true, allowed: true, admin: true });
  assert.equal((await operator.api.GET(get("?leadSearch=Test"))).status, 403);
  assert.equal((await operator.api.GET(get("?lead=" + id))).status, 403);
  assert.equal(operator.tables(), 0);
});

const manualBooking = () => ({
  action: "create-manual", memberId: id, startsAt: DateTime.utc().plus({ days: 1 }).set({ hour: 10, minute: 0 }).toISO(),
  guest: { firstName: " Maria ", lastName: "Rossi", email: "guest@example.invalid", phone: " +39 333 123 4567 " },
});

test("manual booking validates the guest and does not create or query a lead", async () => {
  const r = await route({ booking: true });
  const invalid = manualBooking();
  invalid.guest.email = "not-an-email";
  assert.equal((await r.api.POST(post(invalid))).status, 400);
  invalid.guest.email = "guest@example.invalid";
  invalid.guest.phone = "not-a-phone";
  assert.equal((await r.api.POST(post(invalid))).status, 400);
  assert.equal(r.tables(), 0);
  assert.equal((await r.api.POST(post({ ...manualBooking(), leadId: id }))).status, 400);
  const result = await r.api.POST(post(manualBooking()));
  assert.equal(result.status, 200);
  assert.equal(r.appointment().owner_request_id, null);
  const { call } = await result.json();
  assert.equal(call.guest_name, "Maria Rossi");
  assert.equal(call.guest_email, "guest@example.invalid");
  assert.equal(call.guest_phone, "+39 333 123 4567");
  assert.deepEqual(r.invited, ["guest@example.invalid"]);
  assert.ok(r.touched.every(name => !name.startsWith("owner_")));
});

test("manual booking in pilot replaces the typed email with the test address server-side", async () => {
  const r = await route({ booking: true, pilot: true, enabled: false, allowed: true });
  const result = await r.api.POST(post(manualBooking()));
  assert.equal(result.status, 200);
  assert.equal(r.appointment().owner_request_id, null);
  assert.deepEqual(r.invited, ["operator@example.invalid"]);
  assert.equal(r.appointment().guest_email, "operator@example.invalid");
  assert.equal((await result.json()).call.guest_email, "operator@example.invalid");
});

test("booking from an existing lead still uses the saved contact and links the appointment to it", async () => {
  const r = await route({ booking: true });
  const { memberId, startsAt } = manualBooking();
  const result = await r.api.POST(post({ action: "create", memberId, startsAt, leadId: id }));
  assert.equal(result.status, 200);
  assert.equal(r.appointment().owner_request_id, id);
  assert.equal(r.appointment().guest_name, undefined);
  const { call } = await result.json();
  assert.equal(call.guest_email, undefined);
  assert.equal(call.guest_phone, undefined);
  assert.deepEqual(r.invited, ["existing@example.invalid"]);
  assert.deepEqual(r.stages, []);
});

const leadBooking = () => {
  const { memberId, startsAt } = manualBooking();
  return { action: "create", memberId, startsAt, leadId: id };
};

test("Google confirmation moves a lead still being qualified, without awarding compensation", async () => {
  const r = await route({ booking: true, admin: true, leadStatus: "to_verify", verified: true });
  const result = await r.api.POST(post(leadBooking()));
  assert.equal(result.status, 200);
  assert.deepEqual(r.steps, ["google", "pipeline", "confirmed"]);
  assert.equal(r.stages[0].p_stage_id, videoStage);
  assert.equal(r.stages[0].p_owner_request_id, id);
  assert.equal(r.stages[0].p_actor_profile_id, id);
  assert.ok(!r.touched.includes("team_lead_verification_claims"));
  const { call: scheduled, inPipeline, verified } = await (await r.api.GET(get("?lead=" + id))).json();
  assert.equal(scheduled.status, "confirmed");
  assert.equal(inPipeline, true);
  assert.equal(verified, true);
  const cancelled = await r.api.POST(post({ action: "cancel", id: scheduled.id, updatedAt: scheduled.updated_at }));
  assert.equal(cancelled.status, 200);
  assert.equal((await (await r.api.GET(get("?lead=" + id))).json()).call.status, "cancelled");
  assert.equal(r.stages.length, 1);
});

test("pipeline lead is not moved on Google failure or without a unique target and write access", async () => {
  for (const [options, expected] of [
    [{ admin: true, googleFails: true }, 202],
    [{ admin: true, stageExists: false }, 409],
    [{ admin: false }, 403],
  ]) {
    const r = await route({ booking: true, leadStatus: "to_verify", ...options });
    assert.equal((await r.api.POST(post(leadBooking()))).status, expected);
    assert.deepEqual(r.stages, []);
    assert.deepEqual(r.invited, []);
  }
});
