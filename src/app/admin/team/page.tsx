import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { AdminTeamConsole } from "@/components/admin-team-console";
import { getServerSessionProfile } from "@/lib/auth/server-session";
import { videoCallsEnabled, videoPilotFor } from "@/lib/video-calls/server";
import { goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";

export default async function AdminTeamPage() {
  const session = await getServerSessionProfile();

  if (!session?.isSuperAdmin) {
    redirect(session ? "/admin" : "/login?redirect=/admin/team");
  }

  return (
    <AppShell section="admin" eyebrow="Configurazione" title="Team e permessi">
      <AdminTeamConsole showVideoCalls={videoCallsEnabled()} showGold={goldMarketplaceEnabled()} videoPilotMember={videoPilotFor(session.profile.email)?.member} />
    </AppShell>
  );
}
