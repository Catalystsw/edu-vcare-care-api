// Framework-free string helpers (CLAUDE.md §3: `pkg` imports nothing from lib/app/env).
// Home of `normalizeComplaintText` — the input-normalization half of the ai module's
// untrusted-input handling (docs/ai/spec.md §6.1).

// The labelled sentinels that delimit the UNTRUSTED patient block inside the provider `input`
// (ai spec §5.2). Exported so the prompt builder and the normalizer share ONE definition: the
// normalizer strips them from user text (delimiter-injection defense) and the builder is the only
// thing allowed to emit them. Changing one without the other would open the very hole this closes.
export const COMPLAINT_BEGIN_SENTINEL = '<<<PATIENT_COMPLAINT_BEGIN>>>';
export const COMPLAINT_END_SENTINEL = '<<<PATIENT_COMPLAINT_END>>>';

// Zero-width characters: ZWSP, ZWNJ, ZWJ and the BOM. Invisible padding that would otherwise let
// two "identical" complaints hash differently, or let a 2,000-char cap be spent on nothing.
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;

// Bidi overrides + isolates (LRE…RLO, LRI…PDI). Invisible reordering — a display-vs-content
// mismatch is a classic obfuscation channel.
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

// C0/C1 control characters EXCEPT \n (\u000A) and \t (\u0009), which are legitimate in a
// free-text complaint and are normalized by the whitespace pass instead.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// Case-insensitive sentinel matcher. Built from the constants above so the two can never drift.
const SENTINELS = new RegExp(
  `${escapeRegExp(COMPLAINT_BEGIN_SENTINEL)}|${escapeRegExp(COMPLAINT_END_SENTINEL)}`,
  'gi',
);

// Canonicalize a patient complaint BEFORE validation and before any derivative is taken.
// Order matters and mirrors ai spec §6.1 exactly:
//
//   1. NFKC first, so every later step sees canonical text (full-width and look-alike forms
//      collapse to their ASCII equivalents — including full-width sentinel look-alikes).
//   2. strip zero-width characters,
//   3. strip bidi overrides/isolates,
//   4. strip remaining control characters (keeping \n and \t),
//   5. normalize whitespace (CRLF → LF, collapse space/tab runs, 3+ newlines → 2, trim),
//   6. remove the prompt sentinels so a payload cannot close the untrusted block early.
//
// The DTO's length bounds (10..2,000), `input_chars` and `input_sha256` are ALL taken from this
// value, so cosmetic variants (zero-width padding, NBSP, CRLF) collapse to one hash and a
// 2,400-character string of invisible padding is a 400, not a 2,000-token bill.
//
// Pure: same input ⇒ same output, no I/O, no clock, no randomness.
export function normalizeComplaintText(value: string): string {
  const canonical = value
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(BIDI_CONTROLS, '')
    .replace(CONTROL_CHARS, '');

  // Step 6 can leave doubled spaces behind where a sentinel sat, so the whitespace pass runs
  // once more afterwards. Both passes are idempotent, so this is a strict improvement over
  // running it only before removal — the stored `input_chars` stays honest either way.
  return collapseWhitespace(collapseWhitespace(canonical).replace(SENTINELS, ' '));
}

// Are MOST code points outside ASCII? Used to pick a script-aware tokens-per-character estimate for
// the AI spend guard's worst-case reservation: Latin text tokenizes at roughly 4 characters per
// token, Arabic and CJK at roughly 2, so a single constant systematically UNDER-estimates one of
// them — and under-estimating is the direction that lets a request overshoot its token budget.
//
// Deliberately crude and dependency-free: it decides between two constants, not a tokenizer.
// Pure: same input ⇒ same output, no I/O.
export function isMajorityNonAscii(value: string): boolean {
  let total = 0;
  let nonAscii = 0;
  for (const char of value) {
    total += 1;
    if ((char.codePointAt(0) ?? 0) > 0x7f) nonAscii += 1;
  }
  return total > 0 && nonAscii * 2 > total;
}

function collapseWhitespace(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
