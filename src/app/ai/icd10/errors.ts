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
