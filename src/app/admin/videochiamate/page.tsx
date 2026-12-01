import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { TeamVideoCalendar } from "@/components/team-video-calendar";
import { getServerSessionProfile } from "@/lib/auth/server-session";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { videoCallsEnabled, videoCallsDemoEnabled } from "@/lib/video-calls/server";
import { z } from "zod";
import { DateTime } from "luxon";

export default async function VideoCalendarPage({ searchParams }: {
  searchParams: Promise<{ lead?: string; google?: string; day?: string }>;
}) {
  const demo = videoCallsDemoEnabled();
  if (!videoCallsEnabled() && !demo) notFound();
  const session = await getServerSessionProfile();
  if (!session) redirect("/login?redirect=/admin/videochiamate");
  if (!session.isSuperAdmin && (session.teamAccess?.status !== "active" || session.teamAccess.mustChangePassword)) notFound();
  const { lead, google, day } = await searchParams;
  const leadId = z.string().uuid().optional().safeParse(lead);
  return <AppShell section="admin" eyebrow="Team" title="Videochiamate">
    <TeamVideoCalendar demo={demo} initialLead={demo ? undefined : leadId.success ? leadId.data : undefined} googleResult={demo ? undefined : google}
      initialDay={day && /^\d{4}-\d{2}-\d{2}$/.test(day) && DateTime.fromISO(day).isValid ? day : undefined}
      canSearch={session.isSuperAdmin || hasAdminPermission(session.teamAccess?.permissions ?? {}, "leads")} />
  </AppShell>;
}
