import {normalizeQuery, toCodeLookupKey, toDottedCode} from '../../../src/app/ai/icd10/code-pattern';

// Unit: the exact-code short-circuit (icd10 spec §4.2). Pure — this decides whether a query costs
// tokens at all, so its edges matter.

describe('normalizeQuery', () => {
  it('should trim and collapse whitespace so one question is one cache key', () => {
    expect(normalizeQuery('  chest   pain  ')).toBe('chest pain');
  });

  it('should leave an already-canonical query untouched', () => {
    expect(normalizeQuery('chest pain')).toBe('chest pain');
  });
});

describe('toCodeLookupKey — "is this query a bare ICD-10 code?"', () => {
  it.each([
    ['I21.9', 'I219'],
    ['i21.9', 'I219'],
    ['I219', 'I219'],
    ['i219', 'I219'],
    ['I21', 'I21'],
    ['S52.521A', 'S52521A'],
    ['s52521a', 'S52521A'],
  ])('should resolve %s to the dotless lookup key %s', (input, expected) => {
    expect(toCodeLookupKey(normalizeQuery(input))).toBe(expected);
  });

  // These must go down the SEMANTIC path — answering them with one exact row would discard the
  // question the doctor actually asked.
  it.each([
    ['heart attack'],
    ['I21.9 heart attack'],
    ['chest pain radiating to jaw'],
    [''],
    ['I2'],
    ['21.9'],
    ['I21.98765'],
    ['acute myocardial infarction, unspecified'],
  ])('should return null for %p', (input) => {
    expect(toCodeLookupKey(normalizeQuery(input))).toBeNull();
  });

  it('should reject anything containing whitespace, even if it starts with a code', () => {
    expect(toCodeLookupKey('I21 9')).toBeNull();
  });
});

describe('toDottedCode', () => {
  it.each([
    ['I219', 'I21.9'],
    ['I21', 'I21'],
    ['S52521A', 'S52.521A'],
    ['i219', 'I21.9'],
  ])('should render %s as the published form %s', (input, expected) => {
    expect(toDottedCode(input)).toBe(expected);
  });

  it('should round-trip with toCodeLookupKey for every valid code shape', () => {
    for (const code of ['I21.9', 'I21', 'S52.521A', 'E11.9']) {
      expect(toDottedCode(toCodeLookupKey(code) as string)).toBe(code);
    }
  });
});

// Regression: `[0-9A-Z]` accepts pure letters, so ordinary English words of 3-8 characters were
// swallowed by the exact-code path and answered with an empty result. Measured live: `q=stroke`
// returned `mode:"exact_code", count:0` and never reached the semantic search.
describe('toCodeLookupKey — English words must NOT be mistaken for codes', () => {
  it.each([
    ['stroke'], ['cough'], ['fever'], ['asthma'], ['rash'], ['pain'], ['flu'],
    ['burn'], ['ulcer'], ['sepsis'], ['tumor'],
  ])('should send %p down the SEMANTIC path, not the exact-code path', (word) => {
    expect(toCodeLookupKey(normalizeQuery(word))).toBeNull();
  });

  // Requiring a digit is safe: every one of the 98,186 FY2026 codes contains one, including the
  // 20 letter-heavy `QA0.x` codes.
  it('should still accept letter-heavy real codes that contain a digit', () => {
    expect(toCodeLookupKey('QA0')).toBe('QA0');
    expect(toCodeLookupKey('QA0.01')).toBe('QA001');
  });
});
