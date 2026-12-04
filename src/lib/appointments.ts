// Appointment slot rules. Pure and importable from client components (no database access here).
// Times are stored in UTC; calendar math lives in business-time.ts.
import { addDaysISO, businessMinutesOfDay, isValidDateISO, todayISO, zonedTimeToUtc } from "./business-time";
import { APPOINTMENTS, type BookableService } from "./business";
import type { HoursRow } from "./business-profile";

export const BOOKING_WINDOW_DAYS = 60;

export type Slot = { time: string; startsAt: Date; endsAt: Date };

/** An appointment already on the calendar, as far as availability is concerned. */
export type BookedRange = { startsAt: Date; endsAt: Date };

/** What the saved settings say about opening times: the weekly hours and the holiday closed days. */
export type ScheduleContext = { hours: readonly HoursRow[]; closedDates: readonly string[] };

const MS_PER_MINUTE = 60_000;
const TIME_HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** How long that appointment type takes, which also sets the spacing of its slot grid. */
export const appointmentMinutes = (service: BookableService): number => APPOINTMENTS.minutes[service];

/** How many appointments of that type may run at the same time. */
export const concurrentAppointments = (service: BookableService): number => APPOINTMENTS.concurrent[service];

function weekdayOf(dateISO: string): number {
  const [y, mo, d] = dateISO.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

// ─── Slots ─────────────────────────────────────────────────────────────────

function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function openHoursOn(hours: readonly HoursRow[], weekday: number) {
  for (const row of hours) {
    if ("closed" in row) continue;
    if ((row.days as readonly number[]).includes(weekday)) return row;
  }
  return null;
}

/** True when staff marked the whole day closed (a holiday), whatever the weekly hours say. */
export function isClosedDate(dateISO: string, closedDates: readonly string[]): boolean {
  return closedDates.includes(dateISO);
}

/**
 * Every slot on the grid for that day, ignoring the clock. Slots are spaced by the service's own length,
 * so a 30-minute consultation starts every half hour and a 90-minute business appointment every 90 minutes;
 * the last one ends at closing time. `schedule` comes from getBusiness().
 */
export function slotsForDate(dateISO: string, schedule: ScheduleContext, service: BookableService): Slot[] {
  if (!isValidDateISO(dateISO) || isClosedDate(dateISO, schedule.closedDates)) return [];
  const hours = openHoursOn(schedule.hours, weekdayOf(dateISO));
  if (!hours) return [];
  const length = appointmentMinutes(service);
  const close = minutesOf(hours.close);
  const slots: Slot[] = [];
  for (let start = minutesOf(hours.open); start + length <= close; start += length) {
    const time = hhmm(start);
    const startsAt = zonedTimeToUtc(dateISO, time);
    // The spring-forward jump deletes a wall time (2:00–3:00 on the second Sunday in March). That "2 AM"
    // converts to 3 AM, so offering it would sell the same hour twice; skip it. An hour that happens
    // twice (the fall change) is offered once, on its first occurrence.
    if (businessMinutesOfDay(startsAt) !== start) continue;
    slots.push({ time, startsAt, endsAt: new Date(startsAt.getTime() + length * MS_PER_MINUTE) });
  }
  return slots;
}

/** Earliest and latest calendar dates a visitor may book. */
export function bookingWindow(now: Date): { min: string; max: string } {
  const min = todayISO(now);
  return { min, max: addDaysISO(min, BOOKING_WINDOW_DAYS) };
}

/** Slots that are open for business, in the future and inside the booking window. */
export function bookableSlots(dateISO: string, now: Date, schedule: ScheduleContext, service: BookableService): Slot[] {
  const { min, max } = bookingWindow(now);
  if (dateISO < min || dateISO > max) return [];
  return slotsForDate(dateISO, schedule, service).filter((slot) => slot.startsAt.getTime() > now.getTime());
}

/** How many stored appointments run during [start, end). */
function overlapping(booked: readonly BookedRange[], start: Date, end: Date): number {
  return booked.filter((b) => b.startsAt.getTime() < end.getTime() && b.endsAt.getTime() > start.getTime()).length;
}

/**
 * Bookable slots that still have room. `booked` is every appointment that touches that day.
 * Room is about overlap rather than identical start times, because a 90-minute appointment covers the
 * 60-minute slot that starts inside it. A day that already holds the daily limit offers nothing.
 */
export function openSlots(dateISO: string, now: Date, schedule: ScheduleContext, service: BookableService, booked: readonly BookedRange[]): Slot[] {
  if (booked.length >= APPOINTMENTS.perDay) return [];
  const capacity = concurrentAppointments(service);
  return bookableSlots(dateISO, now, schedule, service).filter((slot) => overlapping(booked, slot.startsAt, slot.endsAt) < capacity);
}

/**
 * The first date on or after `fromISO` that still has a bookable time for that service, inside the
 * booking window. Closed days, closed weekdays and days whose times have all passed are skipped, so
 * the booking flow can move past them instead of leaving the visitor on a day with nothing to pick.
 * Null when no day in the window is open.
 */
export function nextOpenDate(fromISO: string, now: Date, schedule: ScheduleContext, service: BookableService): string | null {
  const { min, max } = bookingWindow(now);
  let date = isValidDateISO(fromISO) && fromISO > min ? fromISO : min;
  while (date <= max) {
    if (bookableSlots(date, now, schedule, service).length > 0) return date;
    date = addDaysISO(date, 1);
  }
  return null;
}

/**
 * True when the appointment starts inside the reminder lead. The confirmation that was just sent already
 * carries the time and address, so the day-before cron must not send a second email or text for that
 * booking. Each channel records its own coverage after it succeeds.
 */
export function confirmationCoversReminder(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() - now.getTime() <= APPOINTMENTS.reminderLeadHours * 3_600_000;
}

/** The bookable slot starting at `time` on that date, or null if the business does not offer it. */
export function findBookableSlot(
  dateISO: string,
  time: string,
  now: Date,
  schedule: ScheduleContext,
  service: BookableService,
  booked: readonly BookedRange[] = [],
): Slot | null {
  if (!TIME_HHMM.test(time)) return null;
  return openSlots(dateISO, now, schedule, service, booked).find((slot) => slot.time === time) ?? null;
}
