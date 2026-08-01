import {worstCaseAskTokens} from '../../../src/app/ai/icd10/service/icd10-spend-guard.service';
import {env} from '../../../src/lib/config/env';

// Unit: the reservation must always be >= what the call can actually spend. Under-reserving is the
// one direction the reserve-before-call design exists to prevent (icd10 spec §7).

describe('worstCaseAskTokens', () => {
  it('should be derived from config, not a literal', () => {
    const derived =
      (600 + env.icd10.askCandidates * 40 + 400 + env.icd10.askMaxOutputTokens) * 2;
    expect(worstCaseAskTokens()).toBe(derived);
  });

  it('should scale with the candidate count and the output cap', () => {
    const before = worstCaseAskTokens();
    (env.icd10 as {askCandidates: number}).askCandidates = 25;
    expect(worstCaseAskTokens()).toBeGreaterThan(before);
    (env.icd10 as {askCandidates: number}).askCandidates = 10;
  });

  // A 1,000-char clinical note is ~250 tokens; the old flat 120 under-reserved by half.
  it('should comfortably cover a full-length ask call', () => {
    expect(worstCaseAskTokens()).toBeGreaterThan(2_000);
  });
});
