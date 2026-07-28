import type {ScheduleException} from '../schedules/entity/schedule-exception.entity';
import type {WorkingHour} from '../schedules/entity/working-hour.entity';
import {ExceptionType} from '../schedules/enums';
import type {
  AvailabilityBlock,
  BookingInterval,
  FreeInterval,
  SlotInterval,
} from './types';

// Pure, framework-free slot computation (ADR 0001, timezone-slot-computation skill). SLOTS ARE
// NEVER STORED — availability is `WorkingHours − ScheduleExceptions − active Consultations`, sliced
// into ConsultationType.duration_minutes, computed in the DOCTOR's tz and emitted as UTC instants.
// NO raw offset arithmetic — the doctor-tz ↔ UTC projection derives the offset from the platform
// Intl timezone database at the relevant instant, so it is DST-safe (an offset is not constant
// across the year). This file has NO app/lib imports beyond the schedules entities/enum it reads.

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

// ── Timezone math (DST-safe, derived from Intl) ─────────────────────────────────────────────

// The tz offset (ms to ADD to a UTC instant to get the wall clock) for `tz` at `instant`. Derived
// by formatting the instant's wall clock in `tz` and reading it back as if UTC. DST-safe because
// it is evaluated AT the instant, never a fixed constant.
function tzOffsetMs(tz: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - instant.getTime();
}

// Convert a doctor-tz wall clock (`YYYY-MM-DD` date + minutes-since-local-midnight) to the UTC
// instant it denotes. Two-pass so a DST boundary (where the naive offset differs from the offset
// AT the resolved instant) resolves to the correct instant. `local = utc + offset` ⟹
// `utc = localAsUtc − offset`.
export function wallClockToUtc(date: string, minutes: number, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const localAsUtc = Date.UTC(y, m - 1, d) + minutes * MS_PER_MINUTE;
  const offset1 = tzOffsetMs(tz, new Date(localAsUtc));
  let utc = localAsUtc - offset1;
  const offset2 = tzOffsetMs(tz, new Date(utc));
  if (offset2 !== offset1) utc = localAsUtc - offset2;
  return new Date(utc);
}

// Minutes-since-midnight for an `HH:MM[:SS]` wall-clock string.
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

// The weekday (0 = Sun … 6 = Sat) of a `YYYY-MM-DD` calendar date. A pure date label is
// tz-independent, so plain UTC-day arithmetic is correct here.
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// Every `YYYY-MM-DD` in the half-open range [from, to) (doctor-tz calendar days).
export function eachDate(from: string, to: string): string[] {
  const dates: string[] = [];
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let cursor = Date.UTC(fy, fm - 1, fd);
  const end = Date.UTC(ty, tm - 1, td);
  while (cursor < end) {
    dates.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += MS_PER_DAY;
  }
  return dates;
}

// Whole days between two `YYYY-MM-DD` dates (to − from), for the ≤14-day window check.
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / MS_PER_DAY;
}

// ── Availability blocks (exception overrides the weekly template) ───────────────────────────

// The doctor's effective availability blocks for one local date (spec §4.4 rule 12):
//   - a `day_off` exception    → no availability (empty), zeroing the day;
//   - a `custom_hours` exception → that single window REPLACES the weekly template for that date;
//   - otherwise                 → every `working_hours` block for that weekday (split shifts kept).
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

// ── Booking subtraction + duration slicing ──────────────────────────────────────────────────

// Subtract booked [start, end) instant windows from a single free interval, yielding zero or more
// free sub-intervals (ascending). Bookings are sorted; each removes its overlap from the interval.
export function subtractBookings(
  interval: FreeInterval,
  bookings: BookingInterval[],
): FreeInterval[] {
  const overlapping = bookings
    .filter((b) => b.start.getTime() < interval.end.getTime() && b.end.getTime() > interval.start.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  const free: FreeInterval[] = [];
  let cursor = interval.start.getTime();
  const end = interval.end.getTime();
  for (const b of overlapping) {
    const bs = b.start.getTime();
    const be = b.end.getTime();
    if (bs > cursor) free.push({start: new Date(cursor), end: new Date(Math.min(bs, end))});
    cursor = Math.max(cursor, be);
    if (cursor >= end) break;
  }
  if (cursor < end) free.push({start: new Date(cursor), end: new Date(end)});
  return free;
}

// Slice a free interval into consecutive, non-overlapping slots of `durationMinutes` from the
// interval start; a trailing remainder shorter than the duration is discarded (spec §4.4 rule 14).
export function sliceIntoSlots(interval: FreeInterval, durationMinutes: number): SlotInterval[] {
  const slots: SlotInterval[] = [];
  const step = durationMinutes * MS_PER_MINUTE;
  let start = interval.start.getTime();
  const end = interval.end.getTime();
  while (start + step <= end) {
    slots.push({startsAt: new Date(start), endsAt: new Date(start + step)});
    start += step;
  }
  return slots;
}

// ── The algorithm (spec §4.5) ───────────────────────────────────────────────────────────────

// Compute the ascending slot set for [from, to) (doctor-tz calendar days), clamped to the effective
// UTC bounds `[lower, upper)` (past/horizon already applied by the caller). Pure: all inputs are
// pre-loaded (one query each upstream — no N+1). `bookings` are ACTIVE consultations only.
export function computeSlots(params: {
  from: string;
  to: string;
  timezone: string;
  durationMinutes: number;
  lower: Date;
  upper: Date;
  workingHours: WorkingHour[];
  exceptions: ScheduleException[];
  bookings: BookingInterval[];
}): SlotInterval[] {
  const {from, to, timezone, durationMinutes, lower, upper, workingHours, exceptions, bookings} =
    params;

  if (lower.getTime() >= upper.getTime()) return [];

  const slots: SlotInterval[] = [];
  for (const date of eachDate(from, to)) {
    const blocks = availabilityBlocksForDate(date, weekdayOf(date), workingHours, exceptions);
    for (const block of blocks) {
      // Local wall clock → UTC (DST-safe), then clamp to the effective past/horizon bounds.
      const rawStart = wallClockToUtc(date, block.start, timezone).getTime();
      const rawEnd = wallClockToUtc(date, block.end, timezone).getTime();
      const start = Math.max(rawStart, lower.getTime());
      const end = Math.min(rawEnd, upper.getTime());
      if (end <= start) continue;

      for (const free of subtractBookings({start: new Date(start), end: new Date(end)}, bookings)) {
        slots.push(...sliceIntoSlots(free, durationMinutes));
      }
    }
  }

  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}
