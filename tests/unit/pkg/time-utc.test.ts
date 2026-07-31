import {secondsUntilUtcMidnight, utcDateKey} from '../../../src/pkg/utils/time';

// Unit: the two pure helpers the ai spend guard depends on (ai spec §7.2, rule 20). Budget keys are
// UTC-dated so a reserve and its reconcile can never land on different day counters, and a
// daily-quota 429 carries a Retry-After that expires exactly when the budget resets.
describe('pkg/utils/time — utcDateKey (ai budget day keys, rule 20)', () => {
  it('should return the UTC calendar date as YYYY-MM-DD when given an instant', () => {
    expect(utcDateKey(new Date('2026-07-30T13:45:12.000Z'))).toBe('2026-07-30');
  });

  it('should use the UTC day, not the local day, for an instant that straddles midnight', () => {
    // 23:30 UTC on the 30th is already the 31st in Cairo (UTC+3) — the key must stay the UTC date.
    expect(utcDateKey(new Date('2026-07-30T23:30:00.000Z'))).toBe('2026-07-30');
    expect(utcDateKey(new Date('2026-07-31T00:00:00.000Z'))).toBe('2026-07-31');
  });

  it('should default to now, producing a key that matches the current UTC date', () => {
    expect(utcDateKey()).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe('pkg/utils/time — secondsUntilUtcMidnight (the daily-quota Retry-After)', () => {
  it('should count the seconds to the next UTC midnight', () => {
    expect(secondsUntilUtcMidnight(new Date('2026-07-30T23:59:00.000Z'))).toBe(60);
    expect(secondsUntilUtcMidnight(new Date('2026-07-30T00:00:00.000Z'))).toBe(86_400);
  });

  it('should never return 0, so the Retry-After header is always actionable', () => {
    expect(secondsUntilUtcMidnight(new Date('2026-07-30T23:59:59.999Z'))).toBeGreaterThanOrEqual(1);
  });
});
