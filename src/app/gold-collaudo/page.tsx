import { notFound } from "next/navigation";
import Link from "next/link";
import { LeadCard } from "@/components/lead-card";
import { GoldLeadContactPanel } from "@/components/gold-lead-contact-panel";
import { demoLeads, type MarketplaceLead } from "@/lib/domain/sample-data";
import { goldReference, goldWhatsappHref } from "@/lib/domain/gold-leads";
import { defaultGoldTelegramTemplate, renderGoldTelegramTemplate } from "@/lib/config/telegram-gold-template";

export const dynamic = "force-dynamic";
const ownerRequestId = "dec00001-0000-4000-8000-000000000001";
const title = "Appartamento a Milano";
const gold: MarketplaceLead = {
  ...demoLeads[0],
  id: "offerta-gold",
  title, city: "Milano", province: "Milano", region: "Lombardia", address: "Milano", district: "Milano",
  gold: { status: "available", ownerRequestId },
  propertyType: "Appartamento", timing: "Trattativa privata", services: [],
};

export default async function GoldCollaudoPage({ searchParams }: { searchParams: Promise<{ vista?: string }> }) {
  if (process.env.NODE_ENV !== "development" &&
      !(process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF === "codex/gold-preview")) notFound();
  const { vista } = await searchParams;
  const standard = { ...demoLeads[0], expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  return <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
    <header className="space-y-2 border-b border-slate-200 pb-4">
      <h1 className="text-2xl font-bold text-ink">Collaudo Lead GOLD</h1>
      <p className="text-sm text-muted">Immobile e referente fittizi. Nessun dato salvato, nessun invio Telegram.</p>
      <nav className="flex flex-wrap gap-2" aria-label="Anteprime">
        <Link className="btn btn-secondary" href="/gold-collaudo">Marketplace</Link>
        <Link className="btn btn-secondary" href="/gold-collaudo?vista=dettaglio">Dettaglio GOLD</Link>
        <Link className="btn btn-secondary" href="/gold-collaudo?vista=telegram">Template GOLD</Link>
      </nav>
    </header>
    {vista === "dettaglio" ? <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_360px]">
      <article className="card p-5"><h2 className="text-xl font-bold text-ink">{title}</h2><p className="mt-2 text-sm text-muted">Milano</p></article>
      <aside className="card !border-2 !border-amber-500 p-5">
        <GoldLeadContactPanel status="available" ownerRequestId={ownerRequestId}
          whatsappHref={goldWhatsappHref("12025550129", "Referente Demo", title, ownerRequestId)} />
        <p className="mt-3 text-xs text-muted">Il link WhatsApp usa un numero fittizio.</p>
      </aside>
    </div> : vista === "telegram" ? <section className="card p-5">
      <h2 className="font-bold text-ink">Anteprima · Template GOLD</h2>
      <p className="mt-4 whitespace-pre-wrap break-words text-sm text-ink">{renderGoldTelegramTemplate(defaultGoldTelegramTemplate, {
        title, location: "Milano", property_type: "Appartamento", reference: goldReference(ownerRequestId),
      })}</p>
    </section> : vista === "standard" ? <article className="card p-5">
      <h2 className="text-xl font-bold text-ink">{standard.title}</h2>
      <p className="mt-2 text-sm text-muted">Esempio Premium, nessun acquisto disponibile in questo collaudo.</p>
    </article> : <div className="grid gap-4 sm:grid-cols-2">
      <LeadCard lead={gold} detailHref="/gold-collaudo?vista=dettaglio" />
      <LeadCard lead={standard} detailHref="/gold-collaudo?vista=standard" />
    </div>}
  </main>;
}
