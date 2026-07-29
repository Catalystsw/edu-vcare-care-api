import {WorkingHour} from '../../../src/app/schedules/entity/working-hour.entity';
import {ScheduleException} from '../../../src/app/schedules/entity/schedule-exception.entity';
import {ExceptionType} from '../../../src/app/schedules/enums';
import {
  availabilityBlocksForDate,
  computeSlots,
  daysBetween,
  eachDate,
  sliceIntoSlots,
  subtractBookings,
  wallClockToUtc,
  weekdayOf,
} from '../../../src/app/doctors-discovery/slot-window';
import type {BookingInterval, SlotInterval} from '../../../src/app/doctors-discovery/types';

// Unit: the pure, framework-free slot engine (ADR 0001, timezone-slot-computation skill; spec §4.4
// / §4.5). Fixed tz fixtures, no clock/DB/mocks. Slots are NEVER stored — computed here.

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

function exc(
  date: string,
  type: ExceptionType,
  startTime: string | null,
  endTime: string | null,
): ScheduleException {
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

const FAR_PAST = new Date('2000-01-01T00:00:00Z');
const FAR_FUTURE = new Date('2100-01-01T00:00:00Z');
const iso = (s: SlotInterval) => [s.startsAt.toISOString(), s.endsAt.toISOString()];

// 2026-07-13 is a Monday (weekday 1).
const MON = '2026-07-13';

describe('wallClockToUtc (DST-safe)', () => {
  it('resolves a summer wall clock in a DST zone (EDT, UTC-4)', () => {
    // 09:00 local New York in July → 13:00Z.
    expect(wallClockToUtc('2026-07-13', 9 * 60, 'America/New_York').toISOString()).toBe(
      '2026-07-13T13:00:00.000Z',
    );
  });

  it('resolves a winter wall clock in the same zone differently (EST, UTC-5) — DST-safe', () => {
    // 09:00 local New York in January → 14:00Z (offset is NOT constant across the year).
    expect(wallClockToUtc('2026-01-12', 9 * 60, 'America/New_York').toISOString()).toBe(
      '2026-01-12T14:00:00.000Z',
    );
  });

  it('is identity in UTC', () => {
    expect(wallClockToUtc('2026-07-13', 9 * 60, 'UTC').toISOString()).toBe(
      '2026-07-13T09:00:00.000Z',
    );
  });
});

describe('date helpers', () => {
  it('weekdayOf labels the calendar date', () => {
    expect(weekdayOf('2026-07-13')).toBe(1); // Monday
    expect(weekdayOf('2026-07-12')).toBe(0); // Sunday
  });

  it('eachDate walks the half-open [from, to) range', () => {
    expect(eachDate('2026-07-13', '2026-07-16')).toEqual(['2026-07-13', '2026-07-14', '2026-07-15']);
    expect(eachDate('2026-07-13', '2026-07-13')).toEqual([]);
  });

  it('daysBetween measures whole days', () => {
    expect(daysBetween('2026-07-13', '2026-07-27')).toBe(14);
    expect(daysBetween('2026-07-13', '2026-07-13')).toBe(0);
  });
});

describe('availabilityBlocksForDate', () => {
  it('uses the weekly template when no exception applies', () => {
    expect(availabilityBlocksForDate(MON, 1, [wh(1, '09:00', '17:00')], [])).toEqual([
      {start: 540, end: 1020},
    ]);
  });

  it('day_off zeroes the date entirely', () => {
    const blocks = availabilityBlocksForDate(MON, 1, [wh(1, '09:00', '17:00')], [
      exc(MON, ExceptionType.DayOff, null, null),
    ]);
    expect(blocks).toEqual([]);
  });

  it('custom_hours REPLACES the weekly template for that date', () => {
    const blocks = availabilityBlocksForDate(MON, 1, [wh(1, '09:00', '17:00')], [
      exc(MON, ExceptionType.CustomHours, '13:00', '15:00'),
    ]);
    expect(blocks).toEqual([{start: 780, end: 900}]);
  });

  it('keeps split shifts', () => {
    const blocks = availabilityBlocksForDate(MON, 1, [wh(1, '09:00', '12:00'), wh(1, '14:00', '17:00')], []);
    expect(blocks).toEqual([{start: 540, end: 720}, {start: 840, end: 1020}]);
  });
});

describe('subtractBookings', () => {
  const interval = {start: new Date('2026-07-13T09:00:00Z'), end: new Date('2026-07-13T11:00:00Z')};

  it('removes an overlapping booking, yielding free sub-intervals', () => {
    const bk: BookingInterval[] = [
      {start: new Date('2026-07-13T10:00:00Z'), end: new Date('2026-07-13T10:30:00Z')},
    ];
    expect(subtractBookings(interval, bk).map((f) => [f.start.toISOString(), f.end.toISOString()])).toEqual([
      ['2026-07-13T09:00:00.000Z', '2026-07-13T10:00:00.000Z'],
      ['2026-07-13T10:30:00.000Z', '2026-07-13T11:00:00.000Z'],
    ]);
  });

  it('ignores a non-overlapping booking', () => {
    const bk: BookingInterval[] = [
      {start: new Date('2026-07-13T12:00:00Z'), end: new Date('2026-07-13T12:30:00Z')},
    ];
    expect(subtractBookings(interval, bk)).toHaveLength(1);
  });
});

describe('sliceIntoSlots', () => {
  const interval = {start: new Date('2026-07-13T09:00:00Z'), end: new Date('2026-07-13T10:00:00Z')};

  it('slices into consecutive duration-sized slots', () => {
    expect(sliceIntoSlots(interval, 30).map(iso)).toEqual([
      ['2026-07-13T09:00:00.000Z', '2026-07-13T09:30:00.000Z'],
      ['2026-07-13T09:30:00.000Z', '2026-07-13T10:00:00.000Z'],
    ]);
  });

  it('drops a trailing remainder shorter than the duration', () => {
    // 45-min type over a 60-min window ⇒ ONE slot; the trailing 15 min are discarded.
    expect(sliceIntoSlots(interval, 45).map(iso)).toEqual([
      ['2026-07-13T09:00:00.000Z', '2026-07-13T09:45:00.000Z'],
    ]);
  });
});

describe('computeSlots', () => {
  const base = {
    from: MON,
    to: '2026-07-14',
    timezone: 'UTC',
    lower: FAR_PAST,
    upper: FAR_FUTURE,
    exceptions: [] as ScheduleException[],
    bookings: [] as BookingInterval[],
  };

  it('slices working hours into UTC slots (rule 11/14)', () => {
    const slots = computeSlots({...base, durationMinutes: 30, workingHours: [wh(1, '09:00', '10:00')]});
    expect(slots.map(iso)).toEqual([
      ['2026-07-13T09:00:00.000Z', '2026-07-13T09:30:00.000Z'],
      ['2026-07-13T09:30:00.000Z', '2026-07-13T10:00:00.000Z'],
    ]);
  });

  it('renders doctor-tz hours as correct UTC instants — DST-safe (rule 11)', () => {
    // Africa/Cairo observes summer DST (UTC+3) in July 2026, so 09:00–10:00 local ⇒ 06:00Z–07:00Z
    // — NOT the UTC+2 standard-time 07:00Z. Proves the offset is derived AT the instant, not fixed.
    const slots = computeSlots({
      ...base,
      timezone: 'Africa/Cairo',
      durationMinutes: 60,
      workingHours: [wh(1, '09:00', '10:00')],
    });
    expect(slots.map(iso)).toEqual([['2026-07-13T06:00:00.000Z', '2026-07-13T07:00:00.000Z']]);
  });

  it('renders the same doctor-tz hours differently in winter (Cairo standard UTC+2) — DST-safe', () => {
    // 2026-01-12 is a Monday; Cairo winter is UTC+2, so 09:00 local ⇒ 07:00Z (offset is not constant).
    const slots = computeSlots({
      ...base,
      from: '2026-01-12',
      to: '2026-01-13',
      timezone: 'Africa/Cairo',
      durationMinutes: 60,
      workingHours: [wh(1, '09:00', '10:00')],
    });
    expect(slots.map(iso)).toEqual([['2026-01-12T07:00:00.000Z', '2026-01-12T08:00:00.000Z']]);
  });

  it('a day_off exception zeroes the day (rule 12)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 30,
      workingHours: [wh(1, '09:00', '10:00')],
      exceptions: [exc(MON, ExceptionType.DayOff, null, null)],
    });
    expect(slots).toEqual([]);
  });

  it('a custom_hours exception overrides the template (rule 12)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 60,
      workingHours: [wh(1, '09:00', '17:00')],
      exceptions: [exc(MON, ExceptionType.CustomHours, '13:00', '15:00')],
    });
    expect(slots.map(iso)).toEqual([
      ['2026-07-13T13:00:00.000Z', '2026-07-13T14:00:00.000Z'],
      ['2026-07-13T14:00:00.000Z', '2026-07-13T15:00:00.000Z'],
    ]);
  });

  it('subtracts an ACTIVE booking, removing the overlapping slot (rule 13)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 30,
      workingHours: [wh(1, '09:00', '11:00')],
      bookings: [{start: new Date('2026-07-13T10:00:00Z'), end: new Date('2026-07-13T10:30:00Z')}],
    });
    // 10:00 slot removed; 09:00, 09:30, 10:30 remain.
    expect(slots.map((s) => s.startsAt.toISOString())).toEqual([
      '2026-07-13T09:00:00.000Z',
      '2026-07-13T09:30:00.000Z',
      '2026-07-13T10:30:00.000Z',
    ]);
  });

  it('clamps the past bound — a slot never starts before `lower` (rule 15)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 30,
      workingHours: [wh(1, '09:00', '10:00')],
      lower: new Date('2026-07-13T09:30:00Z'),
    });
    // The 09:00 morning slot is gone; only [09:30, 10:00) survives.
    expect(slots.map(iso)).toEqual([['2026-07-13T09:30:00.000Z', '2026-07-13T10:00:00.000Z']]);
  });

  it('clamps the horizon bound — nothing beyond `upper` (rule 16)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 30,
      workingHours: [wh(1, '09:00', '10:00')],
      upper: new Date('2026-07-13T09:30:00Z'),
    });
    expect(slots.map(iso)).toEqual([['2026-07-13T09:00:00.000Z', '2026-07-13T09:30:00.000Z']]);
  });

  it('returns empty when the effective window is fully collapsed (all past / beyond horizon)', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 30,
      workingHours: [wh(1, '09:00', '10:00')],
      lower: new Date('2026-07-13T12:00:00Z'),
      upper: new Date('2026-07-13T09:00:00Z'),
    });
    expect(slots).toEqual([]);
  });

  it('slices each split shift independently', () => {
    const slots = computeSlots({
      ...base,
      durationMinutes: 60,
      workingHours: [wh(1, '09:00', '10:00'), wh(1, '14:00', '15:00')],
    });
    expect(slots.map((s) => s.startsAt.toISOString())).toEqual([
      '2026-07-13T09:00:00.000Z',
      '2026-07-13T14:00:00.000Z',
    ]);
  });
});
