import { formatCurrencyCents } from "@/lib/auth/roles";

export function goldNotificationVariables(offerId: string, title: string, city: string | null) {
  return {
    lead_title: title,
    city: city ?? "",
    city_suffix: city ? ` a ${city}` : "",
    lead_url: `/app/marketplace/${offerId}`,
  };
}

export function wantsImmediateGoldEmail(preference?: {
  transactional_enabled: boolean | null;
  new_lead_frequency: string | null;
}) {
  return (preference?.transactional_enabled ?? true) &&
    (preference?.new_lead_frequency ?? "immediate") === "immediate";
}

export function leadDigestLine(lead: {
  title: string;
  city: string | null;
  shared_price_cents: number;
  exclusive_price_cents: number;
  gold?: boolean;
}) {
  const title = `- ${lead.gold ? "Lead GOLD · " : ""}${lead.title}${lead.city ? `, ${lead.city}` : ""}`;
  return lead.gold ? `${title}: trattativa privata`
    : `${title}: condiviso ${formatCurrencyCents(lead.shared_price_cents)}, esclusivo ${formatCurrencyCents(lead.exclusive_price_cents)}`;
}
