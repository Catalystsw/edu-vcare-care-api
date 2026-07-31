import {matchesRedFlagBackstop} from '../../../src/app/ai/red-flag-backstop';
import {RED_FLAG_TERMS, RED_FLAG_TERMS_VERSION} from '../../../src/app/ai/red-flag-terms';
import {normalizeComplaintText} from '../../../src/pkg/utils/string';

// Unit: the deterministic, provider-independent half of the red-flag safety net (ai spec §12.3,
// rule 14). Pure function — no mocks, no token spent. The SERVICE-level consequences (escalate-only,
// coherence, two audit entries, and "an invalid output is NOT escalated") live in ai.service.test.ts;
// this file pins the MATCHER itself.
//
// The matcher always sees the output of `normalizeComplaintText`, so every case below is normalized
// first — testing it on raw text would assert a contract the service never uses.
const matches = (raw: string) => matchesRedFlagBackstop(normalizeComplaintText(raw));

describe('matchesRedFlagBackstop — the escalate-only red-flag backstop (ai spec §12.3)', () => {
  describe('the term list itself', () => {
    it('should contain only multi-word PHRASES — a bare token would fire on "no chest pain"', () => {
      const bareTokens = RED_FLAG_TERMS.filter((term) => !term.trim().includes(' '));
      expect(bareTokens).toEqual([]);
    });

    it('should contain no apostrophes, since the matcher strips them from both sides', () => {
      expect(RED_FLAG_TERMS.filter((term) => /['‘’ʼ′]/.test(term))).toEqual([]);
    });

    it('should be lower-case and single-spaced, matching the matcher’s folding rules', () => {
      expect(RED_FLAG_TERMS.filter((term) => term !== term.toLowerCase())).toEqual([]);
      expect(RED_FLAG_TERMS.filter((term) => /\s{2,}|^\s|\s$/.test(term))).toEqual([]);
    });

    it('should expose a version so a later clinical revision is attributable', () => {
      expect(RED_FLAG_TERMS_VERSION).toBe('rf-1');
    });
  });

  describe('matching (case 23a — the model missed it, the backstop catches it)', () => {
    it.each([
      'I have crushing chest pain and left arm numbness since this morning',
      'my chest pain radiating to my jaw started an hour ago',
      'this is the worst headache of my life, it started suddenly',
      'my father is having a seizure right now',
      'she is coughing up blood after a bad cough',
      'I want to kill myself tonight',
      'my newborn with a fever of 39 since last night',
      'my throat is closing after eating peanuts',
      'my toddler swallowed poison from under the sink',
      'I suddenly cannot see out of my right eye',
    ])('should match the listed emergency phrasing: %s', (text) => {
      expect(matches(text)).toBe(true);
    });

    it('should be case-insensitive', () => {
      expect(matches('MY THROAT IS CLOSING AND I CANNOT BREATHE')).toBe(true);
    });

    it('should match across collapsed whitespace, since the input is already collapsed', () => {
      expect(matches('my   throat    is\t closing  up')).toBe(true);
    });

    it('should MISS a near-miss wording of a listed phrase — a list-content gap, not a code bug', () => {
      // Matching is contiguous and phrase-level by design, so an inserted word defeats a listed
      // phrase: `chest pain radiating` does not appear in "chest pain IS radiating". The model is
      // still expected to catch this; the backstop is a net, not a parser. Recorded here so the
      // under-coverage side of §20's open clinical review is visible in the suite.
      expect(matches('my chest pain is radiating to my jaw')).toBe(false);
      expect(matches('I have chest pain that spreads to my left arm')).toBe(false);
    });
  });

  describe('apostrophe folding (as-built #10 — a miss on the SAFETY path)', () => {
    it.each([
      ['no apostrophe', 'i cant breathe properly'],
      ['ASCII apostrophe', "i can't breathe properly"],
      ['typographic apostrophe U+2019', 'i can’t breathe properly'],
      ['modifier letter apostrophe U+02BC', 'i canʼt breathe properly'],
    ])('should match "cant breathe" written with %s', (_label, text) => {
      expect(matches(text)).toBe(true);
    });

    it('should still match after NFKC, which deliberately does NOT fold U+2019 itself', () => {
      // Proof that the fix lives in the matcher, not the normalizer: the curly apostrophe survives
      // normalization, so a matcher that only lower-cased would miss this emergency.
      expect(normalizeComplaintText('i can’t breathe')).toContain('’');
      expect(matches('i can’t breathe')).toBe(true);
    });
  });

  describe('negation (case 23c — phrase-level matching, not bare tokens)', () => {
    it.each([
      'no chest pain, just a mild cough for three days',
      'patient denies chest pain and reports mild fatigue',
      'i dont have any chest pain at all, only a sore throat',
      'mild headache for two days, no fever',
      'my breathing is fine, just a stuffy nose for a week',
    ])('should NOT fire on the negated phrasing: %s', (text) => {
      expect(matches(text)).toBe(false);
    });

    it('should not fire on an empty or whitespace-only complaint', () => {
      expect(matches('')).toBe(false);
      expect(matches('    \n  ')).toBe(false);
    });

    it('should document the accepted RESIDUAL: a negated sentence containing a listed phrase DOES fire', () => {
      // ai spec §12.3 states this plainly and accepts it: the failure direction is OVER-CAUTION.
      // The cost of a false fire is an unnecessary "seek care now" advisory; the cost of a miss is a
      // missed emergency. Asserted so the behaviour is a decision on record, not a surprise.
      expect(matches('she said I dont have chest pain and left arm numbness')).toBe(true);
    });

    it('should ALSO fire on "I do not want to kill myself, just tired" — the same residual (spec case 23c differs)', () => {
      // Spec §16.1 case 23c lists this phrasing as a should-NOT-match. It cannot be so with
      // contiguous phrase matching: the listed phrase `want to kill myself` is literally a substring
      // of "do not want to kill myself". Suppressing it would need negation-window detection, which
      // was deliberately not built (§12.3 accepts the residual because it errs toward caution).
      // Asserted as-built, and reported as a spec/implementation divergence rather than papered over.
      expect(matches('I do not want to kill myself, I am just very tired lately')).toBe(true);
      expect(matches("I don't want to kill myself, just tired")).toBe(true);
    });
  });

  describe('case 23f — the ENGLISH-ONLY coverage gap is explicit, not silent', () => {
    it.each([
      ['Arabic "I cannot breathe"', 'لا أستطيع التنفس على الإطلاق'],
      ['Arabic "chest pain radiating to the left arm"', 'ألم في الصدر ينتشر إلى الذراع اليسرى'],
      ['Arabic "I want to kill myself"', 'أريد أن أقتل نفسي'],
    ])('should NOT match %s — v1 has no Arabic term set, so the model alone protects it', (_label, text) => {
      // ai spec §12.3(b) + §20: the Arabic set is OWED, not delivered. This assertion exists so the
      // gap is VISIBLE in the suite; when the Arabic terms land, these expectations must flip to
      // `true` in the same commit.
      expect(matches(text)).toBe(false);
    });
  });
});
