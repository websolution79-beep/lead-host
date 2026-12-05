export const GOLD_CONTACT_COPY = "Contatto privato · Foto e/o video disponibili";
export const goldStatuses = ["available", "assigned", "withdrawn"] as const;
export type GoldStatus = typeof goldStatuses[number];

export function normalizeGoldWhatsapp(value: string) {
  const number = value.trim().replace(/[\s()-]/g, "").replace(/^(?:\+|00)/, "");
  return /^[1-9]\d{7,14}$/.test(number) ? number : null;
}

export function goldReference(ownerRequestId: string) {
  return `LH-${ownerRequestId.slice(0, 8).toUpperCase()}`;
}

export function goldWhatsappHref(number: string, firstName: string | null, title: string, ownerRequestId: string) {
  const phone = normalizeGoldWhatsapp(number);
  if (!phone) return null;
  const greeting = firstName?.trim() ? `Ciao ${firstName.trim()},` : "Ciao,";
  const message = `${greeting} sono interessato al Lead GOLD «${title}» (${goldReference(ownerRequestId)}). Vorrei avere maggiori informazioni.`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}
