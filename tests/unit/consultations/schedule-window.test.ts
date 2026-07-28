import {WorkingHour} from '../../../src/app/schedules/entity/working-hour.entity';
import {ScheduleException} from '../../../src/app/schedules/entity/schedule-exception.entity';
import {ExceptionType} from '../../../src/app/schedules/enums';
import {isWithinWorkingHours, toWallClock} from '../../../src/app/consultations/schedule-window';

// Unit: the pure doctor-tz working-hours guard (spec §4.1 rule 5; timezone-slot-computation skill).
// DST-safe wall-clock projection via Intl — no raw offset math, no DB, no mocks needed.

function wh(weekday: number, startTime: string, endTime: string): WorkingHour {
  return new WorkingHour({
    id: 1,
    publicId: 'wh',
    doctorId: 10,
    weekday,
    startTime,
    endTime,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function exc(date: string, type: ExceptionType, startTime: string | null, endTime: string | null): ScheduleException {
  return new ScheduleException({
    id: 1,
    publicId: 'ex',
    doctorId: 10,
    date,
    type,
    startTime,
    endTime,
    reason: null,
    createdAt: new Date(),
  });
}

describe('toWallClock', () => {
  it('projects a UTC instant onto the doctor tz wall clock (DST-safe)', () => {
    // 2026-07-13T13:30:00Z → New York is UTC-4 in July (EDT) → 09:30 local, Monday.
    const wc = toWallClock(new Date('2026-07-13T13:30:00Z'), 'America/New_York');
    expect(wc.date).toBe('2026-07-13');
    expect(wc.weekday).toBe(1); // Monday
    expect(wc.minutes).toBe(9 * 60 + 30);
  });

  it('renders midnight as 00, never 24 (hourCycle h23)', () => {
    const wc = toWallClock(new Date('2026-07-13T00:00:00Z'), 'UTC');
    expect(wc.minutes).toBe(0);
  });
});

describe('isWithinWorkingHours', () => {
  const tz = 'UTC';
  const start = new Date('2026-07-13T09:30:00Z');
  const end = new Date('2026-07-13T10:00:00Z');
  const weekday = start.getUTCDay(); // 1 = Monday

  it('accepts an interval inside a weekly working block', () => {
    expect(isWithinWorkingHours(start, end, tz, [wh(weekday, '09:00', '17:00')], [])).toBe(true);
  });

  it('rejects an interval starting before the block opens (rule 5)', () => {
    const s = new Date('2026-07-13T08:30:00Z');
    const e = new Date('2026-07-13T09:00:00Z');
    expect(isWithinWorkingHours(s, e, tz, [wh(weekday, '09:00', '17:00')], [])).toBe(false);
  });

  it('rejects an interval ending after the block closes', () => {
    const s = new Date('2026-07-13T16:45:00Z');
    const e = new Date('2026-07-13T17:15:00Z');
    expect(isWithinWorkingHours(s, e, tz, [wh(weekday, '09:00', '17:00')], [])).toBe(false);
  });

  it('rejects the whole day when a day_off exception covers the date', () => {
    const exceptions = [exc('2026-07-13', ExceptionType.DayOff, null, null)];
    expect(isWithinWorkingHours(start, end, tz, [wh(weekday, '09:00', '17:00')], exceptions)).toBe(false);
  });

  it('a custom_hours exception REPLACES the weekly template for that date', () => {
    const exceptions = [exc('2026-07-13', ExceptionType.CustomHours, '10:00', '12:00')];
    // 09:30 is inside the weekly 09:00-17:00 but OUTSIDE the 10:00-12:00 override → rejected.
    expect(isWithinWorkingHours(start, end, tz, [wh(weekday, '09:00', '17:00')], exceptions)).toBe(false);
    // 10:30-11:00 fits the override.
    const s = new Date('2026-07-13T10:30:00Z');
    const e = new Date('2026-07-13T11:00:00Z');
    expect(isWithinWorkingHours(s, e, tz, [wh(weekday, '09:00', '17:00')], exceptions)).toBe(true);
  });

  it('rejects an interval that crosses local midnight (spans two dates)', () => {
    const s = new Date('2026-07-13T23:50:00Z');
    const e = new Date('2026-07-14T00:20:00Z');
    expect(isWithinWorkingHours(s, e, tz, [wh(weekday, '00:00', '23:59')], [])).toBe(false);
  });
});
