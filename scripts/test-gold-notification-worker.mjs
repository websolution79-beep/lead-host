// Runs the actual worker with isolated Supabase and Resend doubles.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/email/gold-notifications.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;

test("GOLD worker sends only immediate email, retries once needed, and does not resend a completed offer", async () => {
  const inbox = [];
  const logs = [];
  const warnings = [];
  let completed = false;
  let providerError = true;
  const db = {
    async rpc(name, payload) {
      assert.equal(name, "claim_marketplace_gold_notification");
      assert.equal(payload.p_offer_id, "offer-1");
      return { data: completed ? [] : [{ title: "Test GOLD", city: "Milano", owner_request_id: "owner-1", lease_until: "lease-1" }] };
    },
    from(table) {
      const filters = {};
      return {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        neq(key, value) { filters[key] = value; return this; },
        order() { return this; },
        limit() { return this; },
        contains(key, value) { filters[key] = value; return this; },
        async returns() {
          assert.equal(table, "property_manager_profiles");
          assert.equal(filters.verification_status, "suspended");
          assert.equal(filters["profiles.status"], "active");
          return { data: ["now", "digest", "muted", "sent"].map((id) => ({
            id, profile_id: id, profiles: { email: id + "@example.invalid" },
          })) };
        },
        async in(key) {
          assert.equal(key, "profile_id");
          if (table === "email_preferences") return { data: [
            { profile_id: "digest", transactional_enabled: true, new_lead_frequency: "daily" },
            { profile_id: "muted", transactional_enabled: false, new_lead_frequency: "immediate" },
          ] };
          assert.equal(table, "email_delivery_logs");
          assert.equal(filters.metadata.gold_offer_id, "offer-1");
          return { data: [{ profile_id: "sent" }, ...logs] };
        },
        async insert(rows) { assert.equal(table, "email_delivery_logs"); logs.push(...rows); return {}; },
        update() { assert.equal(table, "marketplace_gold_notification_jobs"); return this; },
        then(resolve) {
          assert.equal(filters.offer_id, "offer-1");
          assert.equal(filters.retry_at, "lease-1");
          completed = true;
          resolve({});
        },
      };
    },
  };
  const context = createContext({
    AbortSignal,
    console: { warn: (...args) => warnings.push(args) },
    process: { env: { MARKETPLACE_GOLD_NOTIFICATIONS_ENABLED: "true", RESEND_API_KEY: "fake", TRANSACTIONAL_EMAIL_FROM: "from@example.invalid" } },
    fetch: async (url, init) => {
      assert.equal(url, "https://api.resend.com/emails/batch");
      const [email, ...others] = JSON.parse(init.body);
      assert.deepEqual(email.to, ["now@example.invalid"]);
      assert.equal(others.length, 0);
      assert.equal(email.text, "/app/marketplace/offer-1");
      inbox.push(init.headers["Idempotency-Key"]);
      if (providerError) return { ok: false, status: 429 };
      return { ok: true, json: async () => ({ data: [{ id: "fake-provider-id" }] }) };
    },
  });
  const imports = {
    "server-only": {},
    "node:crypto": { createHash },
    "node:timers/promises": { setTimeout: async () => {} },
    "@/lib/config/transactional-email-settings": {
      resolveTransactionalEmailTemplate: async (_db, type) => { assert.equal(type, "lead.gold_available"); return { enabled: true }; },
      renderTransactionalEmailTemplate: ({ variables }) => ({ subject: "Test", html: "", text: variables.lead_url }),
    },
    "@/lib/domain/gold-marketplace-server": { goldMarketplaceEnabled: () => true },
    "@/lib/supabase/server": { createServiceSupabaseClient: () => db },
    "@/lib/supabase/batched-query": { readRowsInIdBatches: async (ids, query) => (await query(ids)).data },
    "./gold-notification-content": {
      goldNotificationVariables: (id) => ({ lead_url: "/app/marketplace/" + id }),
      wantsImmediateGoldEmail: (pref) => !pref || (pref.transactional_enabled && pref.new_lead_frequency === "immediate"),
    },
  };
  const mod = new SourceTextModule(code, { context });
  await mod.link((name) => {
    assert.ok(Object.hasOwn(imports, name), name);
    const data = imports[name];
    return new SyntheticModule(Object.keys(data), function () {
      for (const [key, value] of Object.entries(data)) this.setExport(key, value);
    }, { context });
  });
  await mod.evaluate();

  await mod.namespace.runGoldNotificationWorkerSafely("offer-1");
  assert.equal(warnings.length, 1);
  assert.equal(completed, false);
  assert.equal(logs.length, 0);
  providerError = false;
  await mod.namespace.runGoldNotificationWorkerSafely("offer-1");
  await mod.namespace.runGoldNotificationWorkerSafely("offer-1");
  assert.equal(inbox.length, 2);
  assert.equal(inbox[0], inbox[1]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].provider_message_id, "fake-provider-id");
  assert.equal(completed, true);
});
