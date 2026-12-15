import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AdminApiError, adminApiErrorResponse, requireSuperAdmin } from "@/lib/admin/auth";
import { fetchGoldReferents, getGoldOffer, goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";
import { goldReference, goldStatuses, normalizeGoldWhatsapp } from "@/lib/domain/gold-leads";
import { sendManualGoldLeadToTelegram } from "@/lib/telegram/service";
import { writeAdminAuditLog } from "@/lib/admin/audit";
import { goldNotificationsEnabled, runGoldNotificationWorkerSafely } from "@/lib/email/gold-notifications";

export const maxDuration = 300;

const uuid = z.string().uuid();
const payload = z.discriminatedUnion("action", [
  z.object({ action: z.literal("contact"), memberId: uuid, number: z.string().max(40) }).strict(),
  z.object({ action: z.literal("offer"), ownerRequestId: uuid, memberId: uuid,
    title: z.string().trim().min(2).max(180), description: z.string().trim().min(3).max(2000), status: z.enum(goldStatuses) }).strict(),
]);
const json = (body: object) => NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });

async function authorize(request: NextRequest) {
  const context = await requireSuperAdmin(request);
  if (!goldMarketplaceEnabled()) throw new AdminApiError(404, "Lead GOLD non abilitati.");
  return { db: context.supabase as unknown as SupabaseClient, supabase: context.supabase, actor: context.profile.id };
}

export async function POST(request: NextRequest) {
  try {
    const { db, supabase, actor } = await authorize(request);
    const parsed = z.object({ ownerRequestId: uuid }).strict().safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AdminApiError(400, "Richiesta lead non valida.");
    const offer = await getGoldOffer(db, parsed.data.ownerRequestId);
    if (!offer || offer.status !== "available" || !(await fetchGoldReferents(db, offer.member_id)).length) {
      throw new AdminApiError(409, "Il Lead GOLD non e disponibile per l'invio.");
    }
    const { data: property, error } = await supabase.from("properties").select("city,province,property_type")
      .eq("owner_request_id", offer.owner_request_id).maybeSingle();
    if (error) throw error;
    const message = await sendManualGoldLeadToTelegram({
      id: offer.id, title: offer.title, reference: goldReference(offer.owner_request_id),
      location: [property?.city, property?.province].filter(Boolean).join(", ") || "Italia",
      property_type: property?.property_type ?? "Immobile",
    });
    await writeAdminAuditLog({ supabase, request, actorProfileId: actor, isSuperAdmin: true,
      entityType: "marketplace_gold_offer", entityId: offer.id, action: "lead.gold_telegram_manual_sent",
      after: { provider_message_id: message.message_id } });
    return json({ messageId: message.message_id });
  } catch (error) { return adminApiErrorResponse(error); }
}

export async function GET(request: NextRequest) {
  try {
    const { db } = await authorize(request);
    const memberId = uuid.safeParse(request.nextUrl.searchParams.get("memberId"));
    if (memberId.success) {
      const { data, error } = await db.from("marketplace_gold_contacts").select("whatsapp_number").eq("member_id", memberId.data).maybeSingle();
      if (error) throw error;
      return json({ number: data?.whatsapp_number ? "+" + data.whatsapp_number : "" });
    }
    const owner = uuid.safeParse(request.nextUrl.searchParams.get("ownerRequestId"));
    if (!owner.success) throw new AdminApiError(400, "Richiesta lead non valida.");
    const [offer, referents, video] = await Promise.all([
      getGoldOffer(db, owner.data), fetchGoldReferents(db),
      db.from("team_video_calls").select("member_id").eq("owner_request_id", owner.data)
        .eq("status", "confirmed").lte("starts_at", new Date().toISOString()).order("starts_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    return json({
      offer, referents: referents.map(({ id, name }) => ({ id, name })),
      suggestedId: referents.some(ref => ref.id === video.data?.member_id) ? video.data?.member_id : null,
    });
  } catch (error) { return adminApiErrorResponse(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const { db, supabase, actor } = await authorize(request);
    const parsed = payload.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AdminApiError(400, "Controlla i dati del Lead GOLD.");
    const input = parsed.data;
    if (input.action === "contact") {
      const number = normalizeGoldWhatsapp(input.number);
      if (!number || !/^(?:\+|00)/.test(input.number.trim())) throw new AdminApiError(400, "Inserisci il numero WhatsApp con prefisso internazionale (es. +39).");
      const { error } = await db.from("marketplace_gold_contacts").upsert({
        member_id: input.memberId, whatsapp_number: number, updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      return json({ number: "+" + number });
    }
    const notify = goldNotificationsEnabled();
    const { data, error } = await db.rpc(notify ? "save_marketplace_gold_offer_with_notifications" : "save_marketplace_gold_offer", {
      p_owner_request_id: input.ownerRequestId, p_member_id: input.memberId, p_title: input.title,
      p_public_description: input.description, p_status: input.status, p_actor_profile_id: actor,
    });
    if (error) {
      if (error.message.includes("gold_referent_unavailable")) throw new AdminApiError(409, "Il referente deve essere attivo e avere un numero WhatsApp.");
      if (error.message.includes("gold_lead_not_eligible")) throw new AdminApiError(409, "Questo lead non puo essere pubblicato come GOLD.");
      if (error.message.includes("gold_classic_conversion_blocked")) throw new AdminApiError(409, "L'annuncio classico non risulta ritirato per la conversione o ha acquisti, tentativi di pagamento o booking associati.");
      if (error.message.includes("gold_property_missing")) throw new AdminApiError(409, "Completa prima la scheda immobile.");
      throw error;
    }
    const offer = Array.isArray(data) ? data[0] : data;
    if (!offer?.id) throw new AdminApiError(503, "Lead GOLD non disponibile dopo il salvataggio.");
    if (notify) after(() => runGoldNotificationWorkerSafely(offer.id));
    await writeAdminAuditLog({ supabase, request, actorProfileId: actor, isSuperAdmin: true,
      entityType: "marketplace_gold_offer", entityId: offer.id, action: "lead.gold_saved",
      after: { owner_request_id: input.ownerRequestId, status: input.status, member_id: offer.member_id } });
    return json({ offer });
  } catch (error) { return adminApiErrorResponse(error); }
}
