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

// True if the given moment (Date or Unix seconds) is strictly in the past.
export function isPast(when: Date | number): boolean {
  const ms = typeof when === 'number' ? when * 1000 : when.getTime();
  return ms < Date.now();
}
