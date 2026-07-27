import {addTime, isPast, nowSec, toMs, toSeconds} from '../../../src/pkg/utils/time';

describe('pkg/utils/time', () => {
  describe('toMs', () => {
    it('converts each unit to milliseconds', () => {
      expect(toMs(1, 's')).toBe(1000);
      expect(toMs(1, 'm')).toBe(60_000);
      expect(toMs(1, 'h')).toBe(3_600_000);
      expect(toMs(2, 'd')).toBe(172_800_000);
    });
  });

  describe('toSeconds', () => {
    it('converts to whole seconds', () => {
      expect(toSeconds(1, 'd')).toBe(86_400);
      expect(toSeconds(90, 's')).toBe(90);
    });
  });

  describe('addTime', () => {
    it('offsets a base date by the given amount', () => {
      const base = new Date('2026-01-01T00:00:00.000Z');
      expect(addTime(1, 'h', base).toISOString()).toBe('2026-01-01T01:00:00.000Z');
      expect(addTime(1, 'd', base).toISOString()).toBe('2026-01-02T00:00:00.000Z');
    });

    it('defaults its base to now', () => {
      const before = Date.now();
      const result = addTime(1, 'h').getTime();
      expect(result).toBeGreaterThanOrEqual(before + toMs(1, 'h') - 5);
    });
  });

  describe('nowSec', () => {
    it('returns current time as whole unix seconds', () => {
      const s = nowSec();
      expect(Number.isInteger(s)).toBe(true);
      expect(Math.abs(s - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(1);
    });
  });

  describe('isPast', () => {
    it('is true for a moment in the past', () => {
      expect(isPast(new Date(Date.now() - 1000))).toBe(true);
      expect(isPast(nowSec() - 60)).toBe(true);
    });

    it('is false for a moment in the future', () => {
      expect(isPast(new Date(Date.now() + 60_000))).toBe(false);
      expect(isPast(nowSec() + 60)).toBe(false);
    });
  });
});
