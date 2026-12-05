import { MessageCircle, Star } from "lucide-react";
import { GOLD_CONTACT_COPY, goldReference, type GoldStatus } from "@/lib/domain/gold-leads";

export function GoldLeadBadge() {
  return <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2 py-1 text-xs font-bold text-amber-950">
    <Star size={14} aria-hidden="true" />Lead GOLD
  </span>;
}

export function GoldLeadContactPanel({ status, ownerRequestId, whatsappHref }: {
  status: GoldStatus; ownerRequestId: string; whatsappHref: string | null;
}) {
  return <>
    <GoldLeadBadge />
    <h3 className="mt-3 text-xl font-bold text-ink">Trattativa privata</h3>
    <p className="mt-2 text-sm text-muted">{GOLD_CONTACT_COPY}</p>
    <p className="mt-2 text-sm font-semibold text-amber-950">{goldReference(ownerRequestId)}</p>
    {whatsappHref ? <a href={whatsappHref} target="_blank" rel="noopener noreferrer" className="btn btn-primary mt-5 w-full">
      <MessageCircle size={18} aria-hidden="true" />Contattaci in Privato
    </a> : <p className="mt-4 text-sm text-muted">{status === "assigned" ? "Opportunità assegnata." :
      status === "withdrawn" ? "Opportunità ritirata." : "Contatto momentaneamente non disponibile."}</p>}
  </>;
}
