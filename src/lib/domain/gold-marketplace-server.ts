import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceSupabaseClient } from "@/lib/supabase/server";
import type { MarketplaceLead } from "./sample-data";
import { goldWhatsappHref, type GoldStatus } from "./gold-leads";

export const goldMarketplaceEnabled = () => process.env.MARKETPLACE_GOLD_ENABLED === "true";
export type GoldOffer = { id: string; owner_request_id: string; member_id: string; title: string; public_description: string; status: GoldStatus };
const offerFields = "id,owner_request_id,member_id,title,public_description,status";

type Referent = { member_id: string; whatsapp_number: string; team_members: { status: string; profiles: { status: string; first_name: string | null; last_name: string | null } | null } | null };
export async function fetchGoldReferents(db: SupabaseClient, memberId?: string) {
  let query = db.from("marketplace_gold_contacts").select("member_id,whatsapp_number,team_members(status,profiles!team_members_profile_id_fkey(status,first_name,last_name))");
  if (memberId) query = query.eq("member_id", memberId);
  const { data, error } = await query.returns<Referent[]>();
  if (error) throw error;
  return data.filter(r => r.team_members?.status === "active" && r.team_members.profiles?.status === "active").map(r => ({
    id: r.member_id,
    firstName: r.team_members?.profiles?.first_name ?? null,
    name: [r.team_members?.profiles?.first_name, r.team_members?.profiles?.last_name].filter(Boolean).join(" ") || "Membro del team",
    number: r.whatsapp_number,
  }));
}

export async function getGoldOffer(db: SupabaseClient, ownerRequestId: string) {
  const { data, error } = await db.from("marketplace_gold_offers").select(offerFields)
    .eq("owner_request_id", ownerRequestId).returns<GoldOffer[]>().maybeSingle();
  if (error) throw error;
  return data;
}

type GoldMarketRow = GoldOffer & { published_at: string; properties: {
  region: string | null; province: string | null; city: string | null; property_type: string | null;
  bedrooms: number | null; bathrooms: number | null; beds: number | null; approximate_area_sqm: number | null;
} | null };

export async function getGoldMarketplaceLeads(id?: string, includeClosed = false): Promise<MarketplaceLead[]> {
  if (!goldMarketplaceEnabled()) return [];
  try {
    const db = createServiceSupabaseClient() as unknown as SupabaseClient;
    let query = db.from("marketplace_gold_offers")
      .select(offerFields + ",published_at,properties(region,province,city,property_type,bedrooms,bathrooms,beds,approximate_area_sqm)")
      .order("published_at", { ascending: false });
    if (!includeClosed) query = query.eq("status", "available");
    if (id) query = query.eq("id", id);
    const { data, error } = await query.returns<GoldMarketRow[]>();
    if (error) throw error;
    if (!data.length) return [];
    const counts = await db.rpc("get_marketplace_gold_view_counts", {
      p_offer_ids: data.map(row => row.id),
    });
    // Missing or unavailable counts must not hide otherwise available offers.
    const viewCounts = new Map<string, number>();
    if (Array.isArray(counts.data)) {
      for (const row of counts.data) {
        const count = Number(row?.view_count);
        if (typeof row?.offer_id === "string" && Number.isSafeInteger(count) && count >= 0) {
          viewCounts.set(row.offer_id, count);
        }
      }
    }
    return data.map(row => {
      const property = row.properties;
      const open = row.status === "available";
      const city = property?.city ?? "Località non indicata";
      return {
        id: row.id, gold: { ownerRequestId: row.owner_request_id, status: row.status },
        title: row.title, ownerDescription: row.public_description, ownerVerified: true, sublettingAvailable: false,
        city, region: property?.region ?? "Italia", province: property?.province ?? "Provincia non indicata",
        district: city, address: [property?.city, property?.province].filter(Boolean).join(", ") || city,
        propertyType: property?.property_type ?? "Immobile", bedrooms: property?.bedrooms ?? 0,
        bathrooms: property?.bathrooms ?? 0, beds: property?.beds ?? null, areaSqm: property?.approximate_area_sqm ?? 0,
        timing: "Trattativa privata", services: [], publicStatus: open ? "available" : "unavailable",
        internalStatus: open ? "available" : "cancelled", sharedSlotsSold: 0, exclusivePurchaseId: null,
        publishedAt: row.published_at, expiresAt: row.published_at, detailViewCount: viewCounts.get(row.id) ?? 0,
      };
    });
  } catch {
    console.warn("Lead GOLD non disponibili.");
    return [];
  }
}

export async function getGoldMarketplaceContact(ownerRequestId: string) {
  if (!goldMarketplaceEnabled()) return null;
  try {
    const db = createServiceSupabaseClient() as unknown as SupabaseClient;
    const offer = await getGoldOffer(db, ownerRequestId);
    if (!offer || offer.status !== "available") return null;
    const [referent] = await fetchGoldReferents(db, offer.member_id);
    return referent ? goldWhatsappHref(referent.number, referent.firstName, offer.title, ownerRequestId) : null;
  } catch { return null; }
}
