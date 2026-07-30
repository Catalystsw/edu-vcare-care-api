import {RED_FLAG_TERMS} from './red-flag-terms';

// The deterministic, server-side red-flag backstop (docs/ai/spec.md §12.3).
//
// WHY it exists: a safety invariant should not rest solely on a model's judgement — the same
// reasoning that makes non-overlap a DB constraint rather than an app check (ADR 0002). It is
// deterministic, provider-independent (it still fires when the model is degraded or replaced), and
// fully unit-testable without spending a token.
//
// WHAT IT IS NOT — three bounds that are the whole point:
//   1. ESCALATE-ONLY. A match may set `(redFlag: true, urgency: 'emergency')`. It can never lower
//      `redFlag`, never soften `urgency`, and never rewrite symptoms/duration/specialty. It runs
//      AFTER the coherence step, so rule 14's `redFlag <=> urgency === 'emergency'` still holds.
//   2. It NEVER manufactures a result from a failure. An invalid or truncated model response stays
//      a 502 — Care does not fabricate an emergency advisory out of a parse error.
//   3. It is NOT clinically validated and is ENGLISH-ONLY — see red-flag-terms.ts.
//
// Matching is PHRASE-level, never bare tokens: a bare `chest pain` token fires on "no chest pain".
// Phrase matching reduces negation false-fires; it does not eliminate them ("she said I don't have
// chest pain and left arm numbness" still matches). That residual is ACCEPTED because the failure
// direction is over-caution — the cost of a false fire is an unnecessary "seek care now" advisory,
// the cost of a miss is a missed emergency.

// Apostrophes -- ASCII and typographic (U+2018/U+2019/U+02BC/U+2032) -- are REMOVED for matching, so
// "can't breathe", "can’t breathe" and "cant breathe" all fold to the same haystack. NFKC (the input
// normalizer) deliberately does NOT fold U+2019, so without this a curly apostrophe would silently
// miss an emergency phrase. Removing rather than substituting means the term list needs exactly ONE
// apostrophe-free spelling of each contraction, which is one less way for the list to be subtly wrong.
const APOSTROPHES = /['\u2018\u2019\u02BC\u2032]/g;

// True when the normalized complaint contains any listed emergency phrase.
//
// `normalizedInput` is expected to be the output of `normalizeComplaintText` (NFKC, zero-width and
// bidi stripped, whitespace collapsed) — the same value that produced `input_sha256`, so a match is
// reproducible from the fingerprint's source text and nothing else needs to be stored.
export function matchesRedFlagBackstop(normalizedInput: string): boolean {
  const haystack = foldForMatching(normalizedInput);
  if (haystack.length === 0) return false;
  return RED_FLAG_TERMS.some((term) => haystack.includes(foldForMatching(term)));
}

function foldForMatching(value: string): string {
  return value.replace(APOSTROPHES, '').toLowerCase();
}
