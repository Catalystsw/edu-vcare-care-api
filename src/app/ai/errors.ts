import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9; ai spec §9). The name IS the wire-level `code` in the
// shared envelope `{success:false, error:{code, message, correlationId}}`.
//
// EVERY message here is a FIXED CONSTANT. None is ever interpolated with provider text, model
// output, or the complaint — the global errorHandler prints `err.message` for operational errors, so
// an interpolated message would be a text-leak channel straight to the client (ADR 0011).

// The kill switch (AI_ENABLED=false), checked FIRST: no Redis access, no provider call, no row,
// no audit entry.
export const AiDisabledError = new AppError('AiDisabled', 503, 'AI features are disabled');

// Provider down/timeout after the retry budget, a 429 after `retry-after`, a deterministic provider
// 4xx (bad key/model/schema), or the circuit breaker open. Deliberately ONE code: the client can do
// nothing differently for any of them, and distinguishing them would leak provider internals.
export const AiUnavailableError = new AppError(
  'AiUnavailable',
  503,
  'AI service temporarily unavailable',
);

// Redis unreachable at reserve — FAIL CLOSED. An unmetered LLM endpoint is worse than an
// unavailable one (ADR 0012).
export const AiSpendGuardUnavailableError = new AppError(
  'AiSpendGuardUnavailable',
  503,
  'AI spend guard unavailable',
);

// The platform-wide daily token cap. A 503 (not a 429) because it is not the caller's fault — this
// is a service-side condition.
export const AiGlobalTokenBudgetExceededError = new AppError(
  'AiGlobalTokenBudgetExceeded',
  503,
  'AI daily capacity reached',
);

// The caller's own daily token quota. A 429 (retry tomorrow) with a `Retry-After` to UTC midnight.
export const AiDailyTokenBudgetExceededError = new AppError(
  'AiDailyTokenBudgetExceeded',
  429,
  'Daily AI limit reached',
);

// The model refused, or the provider content-filtered the response. The provider's refusal TEXT is
// discarded — it can echo the user's own words (ai spec §4.3).
export const AiRefusedError = new AppError(
  'AiRefused',
  422,
  'The request could not be processed',
);

// Oversize body, malformed JSON, a prototype-pollution key, a non-object, or an output-DTO/enum
// failure. A 502 — a model failure is NOT a client error, so it must not read as a 400.
export const AiOutputInvalidError = new AppError(
  'AiOutputInvalid',
  502,
  'AI returned an unusable response',
);

// `status === 'incomplete'` (e.g. max_output_tokens). NEVER a partial parse: a truncated body is
// either unparseable or — worse — parseable-but-truncated, and neither may be stored or returned.
export const AiResponseIncompleteError = new AppError(
  'AiResponseIncomplete',
  502,
  'AI response was incomplete',
);

// GET /ai/inferences with a cursor that does not decode to {createdAt, id}.
export const InvalidCursorError = new AppError('InvalidCursor', 400, 'Invalid cursor');
