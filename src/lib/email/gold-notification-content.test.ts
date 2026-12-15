import assert from "node:assert/strict";
import test from "node:test";
import { defaultTransactionalEmailTemplates, renderTransactionalEmailTemplate } from "@/lib/config/transactional-email-settings";
import { goldNotificationVariables, leadDigestLine, wantsImmediateGoldEmail } from "./gold-notification-content";

test("GOLD template links to the offer, without purchase prices or contact details", () => {
  const template = defaultTransactionalEmailTemplates.find((item) => item.id === "lead.gold_available");
  assert.ok(template);
  const rendered = renderTransactionalEmailTemplate({
    template, variables: goldNotificationVariables("gold-id", "Appartamento <test>", "Milano"),
  });
  assert.match(rendered.subject, /GOLD a Milano/);
  assert.match(rendered.html, /href="https?:\/\/[^"]+\/app\/marketplace\/gold-id"/);
  assert.match(rendered.html, /&lt;test&gt;/);
  assert.doesNotMatch(rendered.text, /€|whatsapp\.com|wa\.me/);
});

test("GOLD immediate emails follow the existing PM preference defaults", () => {
  assert.equal(wantsImmediateGoldEmail(), true);
  assert.equal(wantsImmediateGoldEmail({ transactional_enabled: false, new_lead_frequency: "immediate" }), false);
  for (const frequency of ["off", "daily", "every_3_days"]) {
    assert.equal(wantsImmediateGoldEmail({ transactional_enabled: true, new_lead_frequency: frequency }), false);
  }
});

test("mixed digest describes GOLD without treating it as a free purchase", () => {
  const lead = { title: "Appartamento", city: "Milano", shared_price_cents: 2900, exclusive_price_cents: 5000 };
  assert.equal(leadDigestLine({ ...lead, gold: true }), "- Lead GOLD · Appartamento, Milano: trattativa privata");
  assert.match(leadDigestLine(lead), /condiviso.*29,00.*esclusivo.*50,00/);
});
