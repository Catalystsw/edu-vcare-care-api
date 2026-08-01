import {AppError} from '../../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9). The name IS the wire-level `code`.
//
// Every message is a FIXED CONSTANT — never interpolated with the query, a provider message, or a
// row. The global errorHandler prints `err.message`, so interpolation would be a text-leak channel
// (ADR 0011 applies to a search query exactly as it does to a complaint).

// The sub-module's own kill switch, independent of AI_ENABLED. Checked first: no Redis, no DB, no
// provider call.
export const Icd10SearchDisabledError = new AppError('Icd10SearchDisabled', 503, 'ICD-10 search is disabled');

// Provider down, timed out, rate-limited, misconfigured, or breaker open. ONE code deliberately:
// the caller can do nothing differently for any of them, and splitting leaks provider internals.
export const Icd10SearchUnavailableError = new AppError(
  'Icd10SearchUnavailable',
  503,
  'ICD-10 search temporarily unavailable',
);

// Redis unreachable at reserve — fail closed (ADR 0012).
export const Icd10SpendGuardUnavailableError = new AppError(
  'Icd10SpendGuardUnavailable',
  503,
  'ICD-10 search spend guard unavailable',
);

// A platform cap, not the caller's fault — hence 503 rather than 429.
export const Icd10GlobalTokenBudgetExceededError = new AppError(
  'Icd10GlobalTokenBudgetExceeded',
  503,
  'ICD-10 search daily capacity reached',
);

// The caller's own quota — 429, retry tomorrow.
export const Icd10DailyTokenBudgetExceededError = new AppError(
  'Icd10DailyTokenBudgetExceeded',
  429,
  'Daily ICD-10 search limit reached',
);

// The provider returned a wrong-width, non-finite, or missing vector. 502 — a provider-contract
// failure is not a client error and must not read as a 400.
export const Icd10EmbeddingInvalidError = new AppError(
  'Icd10EmbeddingInvalid',
  502,
  'ICD-10 search returned an unusable result',
);

// The catalog has no embedded rows — the ingest script never completed. Its own code because the
// operator fix ("run npm run ingest:icd10") is nothing like the provider-outage fix.
export const Icd10CatalogEmptyError = new AppError('Icd10CatalogEmpty', 503, 'ICD-10 catalog is not loaded');

// ── RAG layer (POST /ai/icd10/ask) ────────────────────────────────────────────────────────────

// The ask surface's own kill switch, separate again from search and from complaint parsing: it is
// the only one of the three that spends CHAT tokens, which is a different cost profile entirely.
export const Icd10AskDisabledError = new AppError(
  'Icd10AskDisabled',
  503,
  'ICD-10 assistant is disabled',
);

// The model returned a code that is NOT in the retrieved candidate set, cited a code we never
// showed it, or produced output the schema accepted but the server rejects. A 502 — the provider is
// healthy and this is a grounding failure, which must never reach a doctor as a code suggestion.
export const Icd10AskUngroundedError = new AppError(
  'Icd10AskUngrounded',
  502,
  'ICD-10 assistant returned an unusable answer',
);

// The model declined, or the provider content-filtered the response.
export const Icd10AskRefusedError = new AppError(
  'Icd10AskRefused',
  422,
  'The request could not be processed',
);

// The ask surface's OWN availability and quota codes. Reusing the search ones would defeat the
// point of giving the two surfaces separate budgets and breakers: a client that gets a 429 on
// /ask needs to know /search still works, and "ICD-10 search temporarily unavailable" on an /ask
// call sends on-call to the wrong runbook entry.
export const Icd10AskUnavailableError = new AppError(
  'Icd10AskUnavailable',
  503,
  'ICD-10 assistant temporarily unavailable',
);

export const Icd10AskDailyTokenBudgetExceededError = new AppError(
  'Icd10AskDailyTokenBudgetExceeded',
  429,
  'Daily ICD-10 assistant limit reached',
);

// A healthy provider returning an unusable payload — deterministic, so a 502 like the search path's
// equivalent, not a "retry later" 503.
export const Icd10AskOutputInvalidError = new AppError(
  'Icd10AskOutputInvalid',
  502,
  'ICD-10 assistant returned an unusable response',
);
