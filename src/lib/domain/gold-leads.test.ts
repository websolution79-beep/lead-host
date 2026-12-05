import assert from "node:assert/strict";
import test from "node:test";
import { goldWhatsappHref, normalizeGoldWhatsapp } from "./gold-leads";
import { defaultGoldTelegramTemplate, renderGoldTelegramTemplate } from "../config/telegram-gold-template";

test("WhatsApp links use the professional number, a prefilled message and the lead reference", () => {
  const href = goldWhatsappHref("+39 (333) 123 4567", "Stefania", "Appartamento a Milano & dintorni", "dabb1234-abcd");
  assert.ok(href);
  const url = new URL(href);
  assert.equal(url.origin, "https://wa.me");
  assert.equal(url.pathname, "/393331234567");
  assert.equal(url.searchParams.get("text"), "Ciao Stefania, sono interessato al Lead GOLD «Appartamento a Milano & dintorni» (LH-DABB1234). Vorrei avere maggiori informazioni.");
  assert.equal(normalizeGoldWhatsapp("00393331234567"), "393331234567");
  assert.equal(goldWhatsappHref("https://example.invalid", "Stefania", "Immobile", "dabb1234-abcd"), null);
});

test("the GOLD template renders only approved variables and does not contain price placeholders", () => {
  const rendered = renderGoldTelegramTemplate(defaultGoldTelegramTemplate + "\n{{exclusive_price}}", {
    title: "Appartamento a Milano", location: "Milano", property_type: "Appartamento", reference: "LH-DEMO0001",
  });
  assert.match(rendered, /Appartamento a Milano/);
  assert.match(rendered, /LH-DEMO0001/);
  assert.doesNotMatch(rendered, /\{\{|€|50,00/);
});
