// Framework-free time helpers (CLAUDE.md §8): never inline ms/second math for
// token expiry, cookie maxAge, cache TTLs, etc. Pure functions, no imports.

export type TimeUnit = 's' | 'm' | 'h' | 'd';

const MULTIPLIERS: Record<TimeUnit, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

// Milliseconds for `value` of `unit` (e.g. toMs(1, 'h') === 3_600_000).
export function toMs(value: number, unit: TimeUnit): number {
  return value * MULTIPLIERS[unit];
}

// Whole seconds for `value` of `unit` (e.g. toSeconds(1, 'd') === 86_400).
export function toSeconds(value: number, unit: TimeUnit): number {
  return Math.floor(toMs(value, unit) / 1000);
}

// A Date offset from `from` (default now) by `value` of `unit`.
export function addTime(value: number, unit: TimeUnit, from: Date = new Date()): Date {
  return new Date(from.getTime() + toMs(value, unit));
}

// Current time as whole Unix seconds (matches JWT `iat`/`exp`).
export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

// The UTC calendar date of `now` as `YYYY-MM-DD` — the day component of the ai module's
// token-budget keys (`ai:tok:user:<id>:<YYYY-MM-DD>`, ai spec §7.2). Explicitly UTC so budgets
// reset at UTC midnight everywhere regardless of server locale, and so the key a request writes
// is the key the next request reads (CLAUDE.md §8: timestamps are UTC, never inline offset math).
export function utcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

// Seconds from `now` until the next UTC midnight — the `Retry-After` for a per-user daily
// token-budget rejection (ai spec §3.4). Always >= 1 so the header is never `0`.
export function secondsUntilUtcMidnight(now: Date = new Date()): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

// True if the given moment (Date or Unix seconds) is strictly in the past.
export function isPast(when: Date | number): boolean {
  const ms = typeof when === 'number' ? when * 1000 : when.getTime();
  return ms < Date.now();
}

// Render a UTC instant on a named timezone's wall clock. `hourCycle: 'h23'` so midnight is 00, not
// 24. Used to hand the booking agent a doctor-local time it can quote verbatim — the model must
// never compute one itself, because a time it derived is a time no tool returned.
export function toWallClockParts(instant: Date, timeZone: string): {date: string; time: string} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return {date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}`};
}
