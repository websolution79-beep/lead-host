import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as crypto from "node:crypto";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";
import { z } from "zod";

async function loadRoute({ email = "member@example.invalid", pilot = false, enabled = true, hostExists = true, revokedOnSave = false } = {}) {
  const memberMatches = [];
  const writes = [];
  const connection = { enabled, google_subject: "subject", google_calendar_id: "video-calendar", google_refresh_secret: "mock-secret", google_busy_calendar_ids: null };
  class GoogleError extends Error {}
  const modules = {
    "node:crypto": crypto, "next/server": { NextResponse }, zod: { z },
    "@/lib/auth/server-session": { getServerSessionProfile: async () => ({
      profile: { id: "profile", email }, teamAccess: { status: "active", memberId: "signed-in-member" },
    }) },
    "@/lib/video-calls/server": {
      assertVideoCallsEnabled: () => {},
      privateHeaders: { "Cache-Control": "private, no-store" },
      videoPilotFor: () => pilot ? { member: "member@example.invalid" } : null,
      videoDb: () => ({ from: table => {
        assert.equal(table, "team_video_hosts");
        let updated = false;
        let otherMember = false;
        let requireEnabled = false;
        const query = {
          select: () => query,
          eq: (field, value) => {
            if (field === "member_id") memberMatches.push(value);
            if (field === "enabled") requireEnabled = value;
            return query;
          },
          neq: () => { otherMember = true; return query; },
          update: values => { updated = true; writes.push(values); return query; },
          maybeSingle: async () => ({
            data: otherMember || !hostExists || (updated && requireEnabled && revokedOnSave) ? null
              : updated ? { member_id: "signed-in-member" } : connection,
            error: null,
          }),
        };
        return query;
      } }),
    },
    "@/lib/video-calls/google": {
      accessToken: async () => "mock-token",
      listGoogleCalendars: async () => [{ id: "primary" }, { id: "work" }],
      googleBusy: async (_token, _start, _end, ids) => { if (ids && !ids.includes("work")) throw new Error("blocked"); return []; },
      callbackPath: "/api/admin/video-calls/google/callback",
      googleConfig: () => ({ origin, id: "demo-client", redirect: origin + "/api/admin/video-calls/google/callback" }),
      googleScopes: ["openid"],
      seal: () => "mock-state",
      open: () => JSON.stringify({ exp: Date.now() + 60_000, profileId: "profile", nonce: "state", verifier: "verifier" }),
      oauthToken: async () => ({ access_token: "mock-token", refresh_token: "mock-refresh" }),
      googleSubject: async () => ({ sub: "subject" }),
      videoGoogleCalendar: async (_token, existing) => { assert.equal(existing, "video-calendar"); return { id: existing }; },
      maxBusyCalendars: 20,
      GoogleError,
      ...Object.fromEntries(["googleEmailScope", "googleCalendarListScope", "GoogleCalendarResponseError"].map(name => [name, undefined])),
    },
  };
  const context = createContext({ URL, URLSearchParams, Date });
  const file = await readFile(new URL("../src/app/api/admin/video-calls/google/[action]/route.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const route = new SourceTextModule(code, { context });
  await route.link(name => new SyntheticModule(Object.keys(modules[name]), function () {
    for (const [k, v] of Object.entries(modules[name])) this.setExport(k, v);
  }, { context }));
  await route.evaluate();
  return { route: route.namespace, memberMatches, writes };
}

const origin = "https://example.invalid";
const url = origin + "/api/admin/video-calls/google/calendars";
const context = { params: Promise.resolve({ action: "calendars" }) };
const post = (body, requestOrigin = origin) => new NextRequest(url, {
  method: "POST", headers: { origin: requestOrigin, "Content-Type": "application/json", "X-LeadHost-Video": "1" },
  body: JSON.stringify(body),
});

test("calendar preferences are private and save only selected calendars for the signed-in member", async () => {
  const { route, memberMatches, writes } = await loadRoute();
  const result = await route.GET(new NextRequest(url), context);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  const settings = await result.json();
  assert.deepEqual(settings.selected, ["primary"]);
  assert.equal(JSON.stringify(settings).includes("mock-secret"), false);
  assert.equal((await route.POST(post({ ids: ["work"], memberId: "somebody-else" }), context)).status, 400);
  assert.equal((await route.POST(post({ ids: ["video-calendar"] }), context)).status, 400);
  assert.equal((await route.POST(post({ ids: ["primary"] }), context)).status, 409);
  assert.equal((await route.POST(post({ ids: ["work"] }, "https://other.invalid"), context)).status, 403);
  assert.equal(writes.length, 0);
  assert.equal((await route.POST(post({ ids: ["work", "work"] }), context)).status, 200);
  assert.deepEqual(Array.from(writes[0].google_busy_calendar_ids), ["work"]);
  assert.ok(memberMatches.every(id => id === "signed-in-member"));
});

test("the test operator cannot read or change the pilot member's calendars", async () => {
  const { route, memberMatches } = await loadRoute({ pilot: true, email: "operator@example.invalid" });
  assert.equal((await route.GET(new NextRequest(url), context)).status, 403);
  assert.equal((await route.POST(post({ ids: ["work"] }), context)).status, 403);
  assert.deepEqual(memberMatches, []);
});

const actionContext = action => ({ params: Promise.resolve({ action }) });
const getAction = action => new NextRequest(origin + "/api/admin/video-calls/google/" + action);

test("members not bookable cannot start or finish OAuth or change calendar preferences", async () => {
  for (const options of [{ enabled: false }, { hostExists: false }]) {
    const { route, writes } = await loadRoute(options);
    for (const action of ["connect", "callback"]) {
      const response = await route.GET(getAction(action), actionContext(action));
      assert.equal(new URL(response.headers.get("location")).searchParams.get("google"), "not-bookable");
    }
    assert.equal((await route.GET(new NextRequest(url), context)).status, 403);
    assert.equal((await route.POST(post({ ids: ["work"] }), context)).status, 403);
    assert.deepEqual(writes, []);
  }
});

test("a non-bookable member can still disconnect; a bookable member can start OAuth", async () => {
  const disabled = await loadRoute({ enabled: false });
  const disconnect = new NextRequest(origin + "/api/admin/video-calls/google/disconnect", {
    method: "POST", headers: { origin, "X-LeadHost-Video": "1" },
  });
  assert.equal((await disabled.route.POST(disconnect, actionContext("disconnect"))).status, 204);
  assert.equal(disabled.writes.length, 1);
  assert.equal(disabled.writes[0].google_refresh_secret, null);
  const enabled = await loadRoute();
  const response = await enabled.route.GET(getAction("connect"), actionContext("connect"));
  assert.equal(new URL(response.headers.get("location")).hostname, "accounts.google.com");
});

test("OAuth saves the existing connection only while the host stays enabled", async () => {
  for (const revokedOnSave of [false, true]) {
    const { route } = await loadRoute({ revokedOnSave });
    const request = new NextRequest(origin + "/api/admin/video-calls/google/callback?state=state&code=demo", {
      headers: { cookie: "leadhost_video_google=mock-state" },
    });
    const response = await route.GET(request, actionContext("callback"));
    assert.equal(new URL(response.headers.get("location")).searchParams.get("google"), revokedOnSave ? "not-bookable" : "connected");
  }
});
