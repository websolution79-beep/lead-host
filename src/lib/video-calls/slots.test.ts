import assert from "node:assert/strict";
import test from "node:test";
import type { CalendarEntry } from "@/lib/team-calendar";
import { isVideoSlotFree, slotEnd } from "./slots";

const shift: CalendarEntry = {
  id: "shift", member_id: "member", kind: "available", start_date: "2026-12-01",
  end_date: "2026-12-01", all_day: false, start_time: "09:00", end_time: "18:15",
  repeats_weekly: false, repeat_until: null, updated_at: "", note: "",
};
const time = (hhmm: string) => `2026-12-01T${hhmm}:00+01:00`;
const isFree = (hhmm: string, shifts = [shift], booked: { start: string; end: string }[] = [],
  google: { start: string; end: string }[] | null = []) => isVideoSlotFree(time(hhmm), shifts, booked, google, 0);

test("requires a complete half-hour inside a shift and on a slot boundary", () => {
  assert.equal(isFree("09:00"), true);
  assert.equal(isFree("17:30"), true);
  assert.equal(isFree("18:00"), false);
  assert.equal(isFree("09:15"), false);
  assert.equal(isFree("10:00", []), false);
});
test("unavailable Google and partial overlaps fail closed; touching endpoints do not overlap", () => {
  assert.equal(isFree("10:00", [shift], [], null), false);
  const blocked = [{ start: time("10:15"), end: time("10:30") }];
  assert.equal(isFree("10:00", [shift], blocked), false);
  assert.equal(isFree("10:00", [shift], [], blocked), false);
  assert.equal(isFree("10:30", [shift], blocked, blocked), true);
});
test("whole-day and recurring absences override an available shift", () => {
  const absence: CalendarEntry = { ...shift, id: "absence", kind: "absent", all_day: true,
    start_date: "2026-11-24", end_date: "2026-11-24", start_time: null, end_time: null,
    repeats_weekly: true, repeat_until: "2026-12-01" };
  assert.equal(isFree("10:00", [shift, absence]), false);
  assert.equal(slotEnd(time("10:00")), "2026-12-01T09:30:00.000Z");
  assert.equal(isVideoSlotFree(time("10:00"), [shift], [], [], Date.parse(time("10:00"))), false);
});
