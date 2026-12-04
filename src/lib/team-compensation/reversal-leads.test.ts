import assert from "node:assert/strict";
import test from "node:test";
import { addReversalLeadDetails } from "./reversal-leads";

test("enriches only visible verification reversals with the existing LH code, including unpublished leads", async () => {
  const reversal = { id: "reversal", eventType: "lead_verification_reversal", amountCents: -300, leadTitle: null };
  const normal = { id: "booking", eventType: "marketplace_booking_call", amountCents: 300, leadTitle: "Villa" };
  const matches: unknown[][] = [];
  const db = { from(table: string) {
    assert.equal(table, "team_compensation_events");
    const query = {
      select: () => query,
      eq: (...args: unknown[]) => { matches.push(args); return query; },
      in: (...args: unknown[]) => { matches.push(args); return query; },
      returns: async () => ({ error: null, data: [{
        id: "reversal", owner_request_id: "1c1513f8-1111-4111-8111-111111111111",
        owner_requests: {
          leads: null,
          owner_contacts: { first_name: "Mario", last_name: "Rossi" },
          properties: { property_type: "Appartamento", city: "Roma", province: null, region: null },
        },
      }] }),
    };
    return query;
  } };
  const result = await addReversalLeadDetails(db as never, [reversal, normal], "member");
  assert.deepEqual(matches, [["event_type", "lead_verification_reversal"], ["id", ["reversal"]], ["member_id", "member"]]);
  assert.deepEqual(result, [{ ...reversal, leadTitle: "Appartamento a Roma", leadOwnerName: "Mario Rossi", leadReference: "LH-1C1513F8" }, normal]);
});

test("does not fetch extra details on a page without verification reversals", async () => {
  const events = [{ id: "booking", eventType: "marketplace_booking_call" }];
  const db = { from() { throw new Error("Unnecessary lookup"); } };
  assert.equal(await addReversalLeadDetails(db as never, events, "member"), events);
});
