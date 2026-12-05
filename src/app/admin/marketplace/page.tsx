import { AppShell } from "@/components/app-shell";
import { MarketplaceFilters } from "@/components/marketplace-filters";
import { fetchCommercialSettings } from "@/lib/config/commercial-settings";
import { getPublishedMarketplaceLeads } from "@/lib/domain/marketplace-leads";
import { createServiceSupabaseClient } from "@/lib/supabase/server";
import { getGoldMarketplaceLeads, goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";
import { getServerSessionProfile } from "@/lib/auth/server-session";

export const dynamic = "force-dynamic";

export default async function AdminMarketplacePage() {
  const supabase = createServiceSupabaseClient();
  const [leads, { settings }, gold] = await Promise.all([
    getPublishedMarketplaceLeads(),
    fetchCommercialSettings(supabase),
    goldMarketplaceEnabled() ? getServerSessionProfile().then(session =>
      session ? getGoldMarketplaceLeads(undefined, session.isSuperAdmin) : []) : [],
  ]);

  return (
    <AppShell section="admin" eyebrow="Marketplace" title="Opportunità disponibili">
      <MarketplaceFilters
        leads={gold.length ? [...gold, ...leads].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)) : leads}
        detailBasePath="/admin/marketplace"
        sharedPurchasesEnabled={settings.sharedPurchasesEnabled}
      />
    </AppShell>
  );
}
