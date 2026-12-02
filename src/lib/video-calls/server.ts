import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AdminApiError } from "@/lib/admin/auth";
import { createServiceSupabaseClient } from "@/lib/supabase/server";

export const videoCallsEnabled = () => process.env.TEAM_VIDEO_CALLS_ENABLED === "true";
export const videoCallsDemoEnabled = () => !videoCallsEnabled() && process.env.TEAM_VIDEO_CALLS_DEMO === "true";
export type VideoPilot = { operator: string; member: string };
const normalizedEmail = (email?: string | null) => email?.trim().toLowerCase() ?? "";
export function videoPilotConfig(): VideoPilot | null {
  const operator = normalizedEmail(process.env.TEAM_VIDEO_CALLS_PILOT_OPERATOR);
  const member = normalizedEmail(process.env.TEAM_VIDEO_CALLS_PILOT_MEMBER);
  return operator && member && operator !== member ? { operator, member } : null;
}
export function videoPilotFor(email?: string | null) {
  const pilot = videoPilotConfig();
  return !videoCallsEnabled() && pilot && [pilot.operator, pilot.member].includes(normalizedEmail(email)) ? pilot : null;
}
export function assertVideoCallsEnabled(email?: string | null) {
  if (!videoCallsEnabled() && !(email === undefined ? videoPilotConfig() : videoPilotFor(email))) {
    throw new AdminApiError(404, "Videochiamate non disponibili.");
  }
}
export const videoDb = () => createServiceSupabaseClient() as unknown as SupabaseClient;
export const privateHeaders = { "Cache-Control": "private, no-store" };
export type Host = {
  member_id: string; enabled: boolean; google_subject: string | null;
  google_calendar_id: string | null; google_refresh_secret: string | null;
  google_busy_calendar_ids: string[] | null;
};
export type VideoCall = {
  id: string; owner_request_id: string | null; member_id: string | null; guest_email: string;
  created_by: string | null;
  guest_name: string | null; guest_phone: string | null;
  starts_at: string; next_starts_at: string | null; status: string; meet_url: string | null;
  operation_id: string; lease_until: string | null; updated_at: string;
};
export const publicCall = ({ id, owner_request_id, member_id, guest_name, guest_email, guest_phone, starts_at, next_starts_at, status, meet_url, updated_at }: VideoCall) =>
  ({ id, owner_request_id, member_id, starts_at, next_starts_at, status, meet_url, updated_at,
    ...(!owner_request_id && guest_name ? { guest_name, guest_email, guest_phone } : {}) });
