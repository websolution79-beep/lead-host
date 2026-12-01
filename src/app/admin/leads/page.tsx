import { AppShell } from "@/components/app-shell";
import { AdminLeadsConsole } from "@/components/admin-leads-console";
import { videoCallsEnabled } from "@/lib/video-calls/server";

export default function AdminLeadsPage() {
  return (
    <AppShell section="admin" eyebrow="Lead" title="Gestione lead">
      <AdminLeadsConsole showVideoCalls={videoCallsEnabled()} />
    </AppShell>
  );
}
