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
async function route({ enabled = true, status = 200, admin = false, pilot = false, allowed = false } = {}) {
  const context = createContext({ URL, Date });
  let tables = 0;
  const unexpected = () => { throw Error("Unexpected Google request"); };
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
    "@/lib/video-calls/google": { accessToken: unexpected, googleBusy: unexpected, syncGoogleEvent: unexpected },
    "@/lib/video-calls/slots": { isVideoSlotFree: unexpected, slotEnd: unexpected },
    "@/lib/video-calls/server": {
      assertVideoCallsEnabled: email => {
        if (!enabled && !(pilot && (email === undefined || email === "operator@example.invalid"))) throw new AdminApiError(404, "Disabled");
      },
      videoPilotFor: () => pilot ? { operator: "operator@example.invalid", member: "member@example.invalid" } : null,
      privateHeaders: {},
      publicCall: unexpected,
      videoDb: () => ({ from() { tables++; throw Error("Unexpected table access"); } }),
    },
  };
  const file = await readFile(new URL("../src/app/api/admin/video-calls/route.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = new SourceTextModule(code, { context });
  await mod.link(name => new SyntheticModule(Object.keys(modules[name]), function () {
    for (const [k, v] of Object.entries(modules[name])) this.setExport(k, v);
  }, { context }));
  await mod.evaluate();
  return { api: mod.namespace, tables: () => tables };
}
const get = (query = "") => new NextRequest("https://example.invalid/api/admin/video-calls" + query);
const post = (body) => new NextRequest("https://example.invalid/api/admin/video-calls", { method: "POST", body: JSON.stringify(body) });

test("disabled feature, missing sessions and Property Managers never reach data", async () => {
  for (const [options, expected] of [[{ enabled: false }, 404], [{ status: 401 }, 401], [{ status: 403 }, 403]]) {
    const r = await route(options);
    assert.equal((await r.api.GET(get())).status, expected);
    assert.equal((await r.api.POST(post({ action: "cancel", id, updatedAt: "2026-12-01T10:00:00Z" }))).status, expected);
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
