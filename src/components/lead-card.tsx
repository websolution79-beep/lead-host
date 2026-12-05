import Link from "next/link";
import {
  ArrowRight,
  BadgePercent,
  Bath,
  BedDouble,
  CalendarClock,
  Eye,
  MapPin,
  Ruler,
  ShieldCheck,
  Star,
  TrendingUp,
  Users,
} from "lucide-react";
import type { MarketplaceLead } from "@/lib/domain/sample-data";
import {
  LEAD_EXCLUSIVE_PRICE_CENTS,
  LEAD_SHARED_PRICE_CENTS,
  formatPublicStatus,
  getVisibleSharedSlotsAvailable,
  isExclusiveAvailable,
  isSharedAvailable,
  parseLeadDate,
} from "@/lib/domain/lead-state";
import { formatCents } from "@/lib/config/commercial";
import {
  StandardLeadBadge,
  VerifiedOwnerBadge,
} from "@/components/verified-owner-badge";
import { SublettingAvailableBadge } from "@/components/subletting-available-badge";
import { GOLD_CONTACT_COPY } from "@/lib/domain/gold-leads";
import { GoldLeadBadge } from "@/components/gold-lead-contact-panel";

type LeadCardProps = {
  lead: MarketplaceLead;
  detailBasePath?: string;
  detailHref?: string;
  sharedPurchasesEnabled?: boolean;
};

export function LeadCard({
  lead,
  detailBasePath = "/app/marketplace",
  detailHref = `${detailBasePath}/${lead.id}`,
  sharedPurchasesEnabled = true,
}: LeadCardProps) {
  const statusStyle = getStatusStyle(lead.publicStatus);
  const expiresAt = parseLeadDate(lead.expiresAt);
  const sharedAvailable = isSharedAvailable({
    internalStatus: lead.internalStatus,
    sharedSlotsSold: lead.sharedSlotsSold,
    exclusivePurchaseId: lead.exclusivePurchaseId,
    expiresAt,
  });
  const exclusiveAvailable = isExclusiveAvailable({
    internalStatus: lead.internalStatus,
    sharedSlotsSold: lead.sharedSlotsSold,
    exclusivePurchaseId: lead.exclusivePurchaseId,
    expiresAt,
  });
  const slotsAvailable = getVisibleSharedSlotsAvailable({
    internalStatus: lead.internalStatus,
    sharedSlotsSold: lead.sharedSlotsSold,
    exclusivePurchaseId: lead.exclusivePurchaseId,
    expiresAt,
  });
  const isExclusiveSold =
    lead.internalStatus === "sold_exclusive" || Boolean(lead.exclusivePurchaseId);
  const sharedPriceCents = lead.sharedPriceCents ?? LEAD_SHARED_PRICE_CENTS;
  const exclusivePriceCents =
    lead.exclusivePriceCents ?? LEAD_EXCLUSIVE_PRICE_CENTS;
  const sharedDiscounted =
    lead.baseSharedPriceCents !== undefined &&
    lead.baseSharedPriceCents > sharedPriceCents;
  const exclusiveDiscounted =
    lead.baseExclusivePriceCents !== undefined &&
    lead.baseExclusivePriceCents > exclusivePriceCents;

  return (
    <article
      className={`card flex min-h-[360px] min-w-0 max-w-full flex-col overflow-hidden p-4 ${lead.gold ? "!border-2 !border-amber-500" : statusStyle.cardBorder}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 max-w-full flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-green">
            {lead.propertyType}
          </p>
          <div className="flex flex-wrap gap-2">
            {lead.gold ? <GoldLeadBadge /> : lead.ownerVerified ? <VerifiedOwnerBadge /> : <StandardLeadBadge />}
            {lead.sublettingAvailable ? <SublettingAvailableBadge /> : null}
          </div>
        </div>
        <span className={statusStyle.badgeClassName}>
          {lead.gold?.status === "assigned" ? "Assegnato" : lead.gold?.status === "withdrawn" ? "Ritirato" : formatPublicStatus(lead.publicStatus)}
        </span>
      </div>

      <Link href={detailHref} className="mt-3 block">
        <h3 className="break-words text-xl font-semibold leading-tight text-ink hover:text-green">
          {lead.title}
        </h3>
      </Link>
      <p className="mt-3 flex items-center gap-2 text-sm text-muted">
        <MapPin size={16} />
        <span className="min-w-0 truncate">{lead.address}</span>
      </p>

      <dl className="mt-5 grid grid-cols-2 gap-3 text-sm text-muted">
        <div className="flex items-center gap-2">
          <BedDouble size={16} />
          <span>{lead.bedrooms} camere</span>
        </div>
        <div className="flex items-center gap-2">
          <Bath size={16} />
          <span>{lead.bathrooms} bagni</span>
        </div>
        <div className="flex items-center gap-2">
          <Ruler size={16} />
          <span>{lead.areaSqm} mq</span>
        </div>
        <div className="flex items-center gap-2">
          <CalendarClock size={16} />
          <span>{lead.timing}</span>
        </div>
      </dl>

      {lead.gold && (
        <section className="mt-5 rounded-lg border border-slate-200 bg-slate-100 p-3.5 text-sm leading-6 text-slate-700" aria-label="Qualifica del proprietario">
          <p className="flex items-center gap-2 font-bold text-ink">
            <ShieldCheck size={17} className="shrink-0 text-amber-800" aria-hidden="true" />
            Proprietario già qualificato
          </p>
          <p className="mt-1.5">
            Il Team di Lead Host ha già contattato il proprietario, che si è dichiarato disponibile a firmare un
            {" "}<strong className="font-semibold text-ink">contratto di gestione o sublocazione</strong>.
          </p>
          <p className="mt-1.5 font-semibold text-ink">Ti seguiremo durante tutto l&apos;iter.</p>
        </section>
      )}

      {lead.services.length > 0 ? (
        <div className="mt-5">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted">
            Servizi richiesti
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {lead.services.slice(0, 3).map((service) => (
              <span
                key={service}
                className="rounded-full bg-fog px-3 py-1 text-xs font-semibold text-ink"
              >
                {service}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {lead.financialEstimate ? (
        <div className="mt-5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-3">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-blue-800">
            <TrendingUp size={14} aria-hidden="true" />
            Incasso lordo annuo stimato
          </p>
          <p className="mt-1 text-lg font-bold text-blue-950">
            {formatEstimateCurrency(lead.financialEstimate.grossAnnualRevenue)}
          </p>
        </div>
      ) : null}

      <div className="mt-auto pt-5">
        {lead.promotionId ? (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
            <BadgePercent size={16} />
            {lead.promotionName ?? "Promozione Marketplace"}
          </div>
        ) : null}
        {lead.gold ? <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-950">{GOLD_CONTACT_COPY}</p> :
        <div className="min-w-0 rounded-lg border border-ink/10 bg-paper p-3 text-sm">
          {sharedPurchasesEnabled ? (
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 font-semibold text-ink">
                <Users size={16} />
                Quote disponibili
              </span>
              <span className="font-bold text-ink">{slotsAvailable}/2</span>
            </div>
          ) : null}
          {isExclusiveSold ? <ExclusiveSoldBadge /> : null}
          {sharedPurchasesEnabled ? (
            <p className="mt-2 text-muted">
              {sharedAvailable
                ? sharedDiscounted
                  ? <PriceWithDiscount
                      baseCents={lead.baseSharedPriceCents!}
                      priceCents={sharedPriceCents}
                      prefix="Condiviso"
                    />
                  : `Condiviso ${formatCents(sharedPriceCents)}`
                : "Condivisione non disponibile"}
            </p>
          ) : null}
          <p className="mt-1 text-muted">
            {exclusiveAvailable
              ? exclusiveDiscounted
                ? <PriceWithDiscount
                    baseCents={lead.baseExclusivePriceCents!}
                    priceCents={exclusivePriceCents}
                    prefix="Esclusiva"
                    suffix="disponibile"
                  />
                : `Esclusiva ${formatCents(exclusivePriceCents)} disponibile`
              : "Esclusiva non disponibile"}
          </p>
        </div>}

        {(lead.detailViewCount ?? 0) >= 2 ? (
          <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-amber-700">
            <Eye size={17} aria-hidden="true" />
            <span>{lead.gold
              ? `Visualizzato ${lead.detailViewCount} volte`
              : `Osservato da ${lead.detailViewCount} Property Manager`}</span>
          </p>
        ) : null}

        <Link className="btn btn-secondary mt-4 w-full" href={detailHref}>
          Vedi dettaglio
          <ArrowRight size={17} />
        </Link>
      </div>
    </article>
  );
}

function formatEstimateCurrency(value: number) {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
    useGrouping: true,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function PriceWithDiscount({
  prefix,
  baseCents,
  priceCents,
  suffix,
}: {
  prefix: string;
  baseCents: number;
  priceCents: number;
  suffix?: string;
}) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span>{prefix}</span>
      <span className="line-through opacity-60">{formatCents(baseCents)}</span>
      <strong className="text-emerald-700">{formatCents(priceCents)}</strong>
      {suffix ? <span>{suffix}</span> : null}
    </span>
  );
}

function ExclusiveSoldBadge() {
  return (
    <span
      className="mt-3 inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-extrabold uppercase leading-tight shadow-[0_8px_24px_rgba(183,121,31,0.16)]"
      style={{
        border: "1px solid #e8a923",
        backgroundColor: "#fff3c4",
        color: "#7a3f00",
      }}
    >
      <Star size={13} fill="#f5b301" color="#f5b301" />
      Acquistato in esclusiva
    </span>
  );
}

function getStatusStyle(status: MarketplaceLead["publicStatus"]) {
  const base =
    "inline-flex min-h-7 max-w-full shrink items-center justify-center rounded-full px-2.5 text-center text-xs font-bold leading-tight whitespace-normal break-words";

  if (status === "available") {
    return {
      cardBorder: "lead-card-available",
      badgeClassName: `${base} bg-mint text-green`,
    };
  }

  if (status === "last_availability") {
    return {
      cardBorder: "lead-card-last",
      badgeClassName: `${base} bg-blue-100 text-blue-700`,
    };
  }

  return {
    cardBorder: "lead-card-unavailable",
    badgeClassName: `${base} bg-red-100 text-red-700`,
  };
}
