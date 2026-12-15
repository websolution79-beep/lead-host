import "server-only";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveTransactionalEmailTemplate, renderTransactionalEmailTemplate, type RenderedTransactionalEmail } from "@/lib/config/transactional-email-settings";
import { goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";
import { createServiceSupabaseClient } from "@/lib/supabase/server";
import { readRowsInIdBatches } from "@/lib/supabase/batched-query";
import { goldNotificationVariables, wantsImmediateGoldEmail } from "./gold-notification-content";

const eventType = "lead.gold_available";
const jobsTable = "marketplace_gold_notification_jobs";
export const goldNotificationsEnabled = () =>
  process.env.VERCEL_ENV !== "preview" &&
  goldMarketplaceEnabled() && process.env.MARKETPLACE_GOLD_NOTIFICATIONS_ENABLED === "true";

type Recipient = { id: string; profile_id: string; profiles: { email: string } };
type Preference = NonNullable<Parameters<typeof wantsImmediateGoldEmail>[0]> & { profile_id: string };
type Claim = { title: string; city: string | null; owner_request_id: string; lease_until: string };

export async function runGoldNotificationWorkerSafely(offerId?: string) {
  if (!goldNotificationsEnabled()) return;
  try {
    const supabase = createServiceSupabaseClient();
    const db = supabase as unknown as SupabaseClient;
    if (!offerId) {
      const { data, error } = await db.from(jobsTable).select("offer_id")
        .is("completed_at", null).lte("retry_at", new Date().toISOString())
        .order("retry_at").limit(1).maybeSingle();
      if (error) throw error;
      offerId = data?.offer_id;
    }
    if (!offerId) return;
    const id = offerId;
    const { data, error } = await db.rpc("claim_marketplace_gold_notification", { p_offer_id: id });
    if (error) throw error;
    const claim = Array.isArray(data) ? (data[0] as Claim | undefined) : undefined;
    if (!claim) return;

    const template = await resolveTransactionalEmailTemplate(supabase, eventType);
    if (template.enabled) {
      const apiKey = process.env.RESEND_API_KEY;
      const from = process.env.TRANSACTIONAL_EMAIL_FROM;
      if (!apiKey || !from) {
        throw new Error("Missing GOLD email configuration");
      }
      const variables = goldNotificationVariables(id, claim.title, claim.city);
      const email = renderTransactionalEmailTemplate({ template, variables });
      const recipients = await getRecipients(db);
      const profileIds = recipients.map((pm) => pm.profile_id);
      const [preferences, sent] = await Promise.all([
        readRowsInIdBatches<Preference>(profileIds, (batch) => db.from("email_preferences")
          .select("profile_id,transactional_enabled,new_lead_frequency").in("profile_id", batch)),
        readRowsInIdBatches<{ profile_id: string }>(profileIds, (batch) => db.from("email_delivery_logs")
          .select("profile_id").eq("event_type", eventType).eq("status", "sent")
          .contains("metadata", { gold_offer_id: id }).in("profile_id", batch)),
      ]);
      const byProfile = new Map(preferences.map((pref) => [pref.profile_id, pref]));
      const alreadySent = new Set(sent.map((row) => row.profile_id));
      const pending = recipients.filter((pm) =>
        !alreadySent.has(pm.profile_id) && wantsImmediateGoldEmail(byProfile.get(pm.profile_id)));
      const deadline = Date.now() + 235_000;
      for (let offset = 0; offset < pending.length; offset += 50) {
        if (offset > 0) await sleep(1000);
        if (Date.now() >= deadline) throw new Error("GOLD email delivery incomplete");
        await deliverGoldBatch(db, id, claim, pending.slice(offset, offset + 50), email, apiKey, from);
      }
    }
    const completion = await db.from(jobsTable).update({ completed_at: new Date().toISOString() })
      .eq("offer_id", id).eq("retry_at", claim.lease_until);
    if (completion.error) throw completion.error;
  } catch (error) {
    console.warn("GOLD notifications pending retry:", error instanceof Error ? error.message : "Database error");
  }
}

async function deliverGoldBatch(
  db: SupabaseClient, offerId: string, claim: Claim, recipients: Recipient[],
  email: RenderedTransactionalEmail, apiKey: string, from: string,
) {
  const ids = recipients.map((pm) => pm.profile_id).join(",");
  const key = createHash("sha256").update(ids).digest("hex");
  const response = await fetch("https://api.resend.com/emails/batch", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `gold-available:${offerId}:${key}`,
    },
    body: JSON.stringify(recipients.map(({ profiles }) => ({
      from, to: [profiles.email], reply_to: "info@leadhost.it",
      subject: email.subject, html: email.html, text: email.text,
    }))),
  });
  if (!response.ok) throw new Error(`GOLD email batch failed (${response.status})`);
  const result = await response.json() as { data?: { id?: string }[] };
  if (result.data?.length !== recipients.length || result.data.some((row) => !row.id)) {
    throw new Error("GOLD email batch response incomplete");
  }
  const sentAt = new Date().toISOString();
  const { error } = await db.from("email_delivery_logs").insert(recipients.map((pm, index) => ({
    profile_id: pm.profile_id, property_manager_id: pm.id, owner_request_id: claim.owner_request_id,
    recipient_email: pm.profiles.email, subject: email.subject, event_type: eventType,
    provider: "resend", provider_message_id: result.data?.[index]?.id,
    status: "sent", sent_at: sentAt, metadata: { gold_offer_id: offerId },
  })));
  if (error) throw error;
}

async function getRecipients(db: SupabaseClient) {
  const recipients = new Map<string, Recipient>();
  const pageSize = 500;
  let cursor: string | undefined;
  for (;;) {
    let query = db.from("property_manager_profiles").select("id,profile_id,profiles!inner(email)")
      .neq("verification_status", "suspended").eq("profiles.status", "active")
      .order("id").limit(pageSize);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query.returns<Recipient[]>();
    if (error) throw error;
    for (const pm of data) recipients.set(pm.profile_id, pm);
    if (data.length < pageSize) return [...recipients.values()];
    cursor = data[data.length - 1].id;
  }
}

type GoldDigestJob = {
  offer: {
    id: string; title: string; published_at: string;
    properties: { city: string | null; province: string | null } | null;
  };
};

export async function getGoldDigestLeads(since: string) {
  if (!goldNotificationsEnabled()) return [];
  const db = createServiceSupabaseClient() as unknown as SupabaseClient;
  const { data, error } = await db.from(jobsTable)
    .select("offer:marketplace_gold_offers!inner(id,title,published_at,properties(city,province))")
    .eq("offer.status", "available").gt("offer.published_at", since)
    .order("created_at", { ascending: false }).limit(40).returns<GoldDigestJob[]>();
  if (error) throw error;
  return data.map(({ offer }) => ({
    id: offer.id, title: offer.title, published_at: offer.published_at,
    city: offer.properties?.city ?? null, province: offer.properties?.province ?? null,
    shared_price_cents: 0, exclusive_price_cents: 0, gold: true as const,
  }));
}
