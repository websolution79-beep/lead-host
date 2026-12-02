import assert from "node:assert/strict";
import test from "node:test";
import { type CalendarEntry } from "@/lib/team-calendar";
import { isVideoSlotFree } from "./slots";

const morning: CalendarEntry = {
  id: "morning", updated_at: "", member_id: "member", kind: "available", start_date: "2026-12-03", end_date: "2026-12-23",
  all_day: false, start_time: "09:45", end_time: "12:30", repeats_weekly: false, repeat_until: null, note: "",
};
const shifts = [morning, { ...morning, id: "afternoon", start_time: "14:30", end_time: "19:00" }];
const free = (day: string, time: string, entries = shifts) =>
  isVideoSlotFree(`${day}T${time}:00+01:00`, entries, [], [], Date.parse("2026-12-02T00:00:00+01:00"));

test("video slots fit fully inside saved daily hours, without filling gaps", () => {
  for (const day of ["2026-12-03", "2026-12-15", "2026-12-23"]) {
    for (const time of ["10:00", "12:00", "14:30", "18:30"]) assert.equal(free(day, time), true, `${day} ${time}`);
    for (const time of ["09:30", "12:30", "14:00", "19:00", "19:30"]) assert.equal(free(day, time), false, `${day} ${time}`);
  }
  assert.equal(free("2026-12-24", "10:00"), false);
});

test("a recurring absence continues to take priority over daily availability", () => {
  const absent: CalendarEntry = { ...morning, id: "absence", kind: "absent", end_date: morning.start_date,
    repeats_weekly: true, repeat_until: "2027-03-02" };
  assert.equal(free("2026-12-10", "10:00", [...shifts, absent]), false);
  assert.equal(free("2026-12-10", "14:30", [...shifts, absent]), true);
  assert.equal(free("2026-12-11", "10:00", [...shifts, absent]), true);
});
