// The exact-code short-circuit (docs/icd10/spec.md §4.2).
//
// A doctor who already knows the code types it. Embedding "I21.9" would spend tokens to ask a
// semantic model a lexical question — and answer it badly, because a bare code carries almost no
// distributional signal and its nearest neighbours are other codes that merely LOOK similar. So a
// query that IS a code is answered by an indexed equality lookup: zero tokens, no provider call,
// no dependency on the provider being up at all.

// ICD-10-CM shape: a letter, two alphanumerics, then optionally 1-4 more alphanumerics. The dot is
// OPTIONAL on purpose — doctors type 'I219' as readily as 'I21.9', and the CDC order file itself is
// dotless — so both normalize to one lookup key.
//
// THE `(?=.*\d)` LOOKAHEAD IS LOAD-BEARING. Without it, `[0-9A-Z]` accepts pure letters, so ordinary
// English words of 3-8 characters were swallowed by the exact-code path and answered with an empty
// result: 'STROKE' parses as S + TR + OKE and never reaches the semantic search at all. Measured
// live — `q=stroke` returned `mode:"exact_code", count:0`.
//
// Requiring at least one digit is safe: **every** one of the 98,186 FY2026 codes contains a digit
// (verified against the loaded catalog). It still admits the 20 letter-heavy codes such as `QA0.01`.
// Anchored, and applied only to input already known to be short, so there is no
// catastrophic-backtracking surface.
const ICD10_QUERY_PATTERN = /^(?=.*\d)[A-Z][0-9A-Z]{2}\.?[0-9A-Z]{0,4}$/;

// Longest possible code: 3 + '.' + 4. A longer string cannot be a code, so it never reaches the
// regex.
const MAX_CODE_LENGTH = 8;

// Collapse whitespace and trim. Applied to EVERY query before anything else, so the cache key, the
// code test and the embedding input all see one canonical spelling — otherwise 'chest  pain' and
// 'chest pain' are two cache entries and two provider calls for one question.
export function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

// Does this query look like a bare ICD-10 code? Case- and dot-insensitive. Returns the DOTLESS
// upper-case lookup key, or null when the query should go down the semantic path.
//
// Returns null for anything containing whitespace: "I21.9 heart attack" is a doctor asking a
// semantic question that happens to mention a code, and short-circuiting it to a single exact row
// would silently discard the rest of what they typed.
export function toCodeLookupKey(normalizedQuery: string): string | null {
  if (normalizedQuery.length === 0 || normalizedQuery.length > MAX_CODE_LENGTH) return null;
  if (/\s/.test(normalizedQuery)) return null;

  const candidate = normalizedQuery.toUpperCase();
  if (!ICD10_QUERY_PATTERN.test(candidate)) return null;

  const dotless = candidate.replace('.', '');
  // A 3-character stem ('I21') is a valid category lookup; anything shorter is not a code.
  return dotless.length >= 3 ? dotless : null;
}

// Insert the published dot: 'I219' -> 'I21.9'. Codes of exactly 3 characters are top-level
// categories and carry no dot.
export function toDottedCode(dotless: string): string {
  const upper = dotless.toUpperCase();
  return upper.length <= 3 ? upper : `${upper.slice(0, 3)}.${upper.slice(3)}`;
}

export {ICD10_QUERY_PATTERN, MAX_CODE_LENGTH};
