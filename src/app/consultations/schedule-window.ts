import type {ScheduleException} from '../schedules/entity/schedule-exception.entity';
import type {WorkingHour} from '../schedules/entity/working-hour.entity';
import {ExceptionType} from '../schedules/enums';
import type {AvailabilityBlock, WallClock} from './types';

// Pure, framework-free doctor-timezone helpers for the booking working-hours guard
// (timezone-slot-computation skill). NO raw offset arithmetic — the wall-clock projection uses the
// platform Intl timezone database, which is DST-safe (an offset is not constant across the year).

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

// Project a UTC instant onto the doctor's wall clock: local calendar date, weekday, and
// minutes-since-local-midnight. Uses `hourCycle: 'h23'` so midnight is 00, never 24.
export function toWallClock(instant: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(instant);

  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';

  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const weekday = WEEKDAY_INDEX[get('weekday')] ?? 0;

  return {
    date: `${year}-${month}-${day}`,
    weekday,
    minutes: hour * 60 + minute,
  };
}

// Minutes-since-midnight for an `HH:MM` wall-clock string.
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

// The doctor's effective availability blocks for a given local date (spec §4.1 rule 5):
//   - a `day_off` exception → no availability (empty);
//   - a `custom_hours` exception → that single window REPLACES the weekly template;
//   - otherwise → every `working_hours` block for that weekday (split shifts supported).
export function availabilityBlocksForDate(
  date: string,
  weekday: number,
  workingHours: WorkingHour[],
  exceptions: ScheduleException[],
): AvailabilityBlock[] {
  const exception = exceptions.find((e) => e.date === date);
  if (exception) {
    if (exception.type === ExceptionType.DayOff) return [];
    if (exception.startTime && exception.endTime) {
      return [{start: hhmmToMinutes(exception.startTime), end: hhmmToMinutes(exception.endTime)}];
    }
    return [];
  }
  return workingHours
    .filter((w) => w.weekday === weekday)
    .map((w) => ({start: hhmmToMinutes(w.startTime), end: hhmmToMinutes(w.endTime)}));
}

// True iff [startsAt, endsAt) falls entirely within a SINGLE availability block on the doctor's
// local date (spec §4.1 rule 5). A consultation that crosses local midnight, or straddles two
// split shifts, does not fit and is rejected. All math is in the doctor's tz.
export function isWithinWorkingHours(
  startsAt: Date,
  endsAt: Date,
  timeZone: string,
  workingHours: WorkingHour[],
  exceptions: ScheduleException[],
): boolean {
  const start = toWallClock(startsAt, timeZone);
  const end = toWallClock(endsAt, timeZone);

  // Must resolve to the same local calendar date (no cross-midnight bookings).
  if (start.date !== end.date) return false;

  const blocks = availabilityBlocksForDate(start.date, start.weekday, workingHours, exceptions);
  return blocks.some((b) => start.minutes >= b.start && end.minutes <= b.end);
}
