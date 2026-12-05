import { AppShell } from "@/components/app-shell";
import { AdminLeadsConsole } from "@/components/admin-leads-console";
import { videoCallsEnabled } from "@/lib/video-calls/server";
import { goldMarketplaceEnabled } from "@/lib/domain/gold-marketplace-server";

export default function AdminLeadsPage() {
  return (
    <AppShell section="admin" eyebrow="Lead" title="Gestione lead">
      <AdminLeadsConsole showVideoCalls={videoCallsEnabled()} showGold={goldMarketplaceEnabled()} />
    </AppShell>
  );
}
