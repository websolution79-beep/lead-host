import type { SupabaseClient } from "@supabase/supabase-js";

type ReportEvent = { id: string; eventType: string; leadTitle?: string | null };
export type ReversalLeadDetails = { leadTitle?: string | null; leadReference?: string; leadOwnerName?: string };
type ReversalRow = {
  id: string;
  owner_request_id: string | null;
  owner_requests: {
    leads: { title: string | null } | null;
    owner_contacts: { first_name: string | null; last_name: string | null } | null;
    properties: { property_type: string | null; city: string | null; province: string | null; region: string | null } | null;
  } | null;
};

export async function addReversalLeadDetails<T extends ReportEvent>(
  supabase: SupabaseClient,
  events: T[],
  memberId?: string,
): Promise<Array<T & ReversalLeadDetails>> {
  const ids = events.filter(event => event.eventType === "lead_verification_reversal").map(event => event.id);
  if (!ids.length) return events;
  // Only enrich the already-authorized page, never fetch a member's unrelated lead contacts.
  let query = supabase.from("team_compensation_events")
    .select("id,owner_request_id,owner_requests(leads(title),owner_contacts(first_name,last_name),properties(property_type,city,province,region))")
    .eq("event_type", "lead_verification_reversal").in("id", ids);
  if (memberId) query = query.eq("member_id", memberId);
  const { data, error } = await query.returns<ReversalRow[]>();
  if (error) {
    console.warn("team_compensation_reversal_lead_details_failed", { code: error.code });
    return events;
  }
  const byId = new Map(data.map(row => [row.id, row]));
  return events.map(event => {
    const row = byId.get(event.id);
    if (!row?.owner_request_id) return event;
    const property = row.owner_requests?.properties;
    const type = property?.property_type?.trim() || "Immobile";
    const place = [property?.city, property?.province, property?.region].find(value => value?.trim())?.trim();
    const contact = row.owner_requests?.owner_contacts;
    return {
      ...event,
      leadTitle: row.owner_requests?.leads?.title?.trim() || event.leadTitle || (place ? `${type} a ${place}` : type),
      leadReference: `LH-${row.owner_request_id.slice(0, 8).toUpperCase()}`,
      leadOwnerName: [contact?.first_name?.trim(), contact?.last_name?.trim()].filter(Boolean).join(" "),
    };
  });
}
