import { DateTime } from "luxon";
import { expandCalendarEntries, TEAM_TIME_ZONE, type CalendarEntry } from "@/lib/team-calendar";

export const VIDEO_CALL_MINUTES = 30;
export type Interval = { start: string; end: string };
const timestamp = (value: string) => DateTime.fromISO(value, { zone: TEAM_TIME_ZONE }).toMillis();

export function slotEnd(start: string) {
  return new Date(Date.parse(start) + VIDEO_CALL_MINUTES * 60_000).toISOString();
}

export function isVideoSlotFree(start: string, shifts: CalendarEntry[], blocked: Interval[], google: Interval[] | null, now = Date.now()) {
  const from = DateTime.fromISO(start, { zone: TEAM_TIME_ZONE });
  if (!from.isValid || from.toMillis() <= now || from.hour < 9 || from.hour >= 20 ||
    from.minute % 30 !== 0 || from.second !== 0 || from.millisecond !== 0 || google === null) return false;
  const end = timestamp(slotEnd(start));
  const overlaps = (i: Interval) => timestamp(i.start) < end && timestamp(i.end) > from.toMillis();
  const day = from.toISODate()!;
  const occurrences = expandCalendarEntries(shifts, day, from.plus({ days: 1 }).toISODate()!);
  return occurrences.some(i => i.kind === "available" && timestamp(i.start) <= from.toMillis() && timestamp(i.end) >= end) &&
    !occurrences.some(i => i.kind === "absent" && overlaps(i)) &&
    !blocked.some(overlaps) && !google.some(overlaps);
}
