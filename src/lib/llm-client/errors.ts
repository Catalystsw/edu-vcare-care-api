import {AppError} from '../error/AppError';
import type {LlmErrorData, LlmUsage} from './types';

// Provider-seam errors (ai spec §4.5). A raw SDK error NEVER leaves lib/llm-client: every failure
// path wraps it in an LlmError whose message is a FIXED CONSTANT, never interpolated with provider
// text, model output, or the complaint. That is what keeps the global errorHandler — which does
// print `err.message` for operational errors — from printing provider content.
//
// The only data an LlmError may carry is numeric: `usage` (so the spend guard can reconcile a
// mid-flight failure against what the provider says it actually consumed) and `retryAfterMs`.
export class LlmError extends AppError {
  readonly usage?: LlmUsage;
  readonly retryAfterMs?: number;

  constructor(code: string, statusCode: number, message: string, data: LlmErrorData = {}) {
    super(code, statusCode, message, true);
    if (data.usage !== undefined) this.usage = data.usage;
    if (data.retryAfterMs !== undefined) this.retryAfterMs = data.retryAfterMs;
  }
}

// Fixed messages — deliberately generic. Never add interpolation here.
const MSG_UNAVAILABLE = 'LLM provider unavailable';
const MSG_RATE_LIMITED = 'LLM provider rate limited';
const MSG_MISCONFIGURED = 'LLM provider request rejected';
const MSG_OUTPUT_INVALID = 'LLM provider returned an unusable response';
const MSG_BREAKER_OPEN = 'LLM circuit breaker open';

// Transport error, timeout, or a 5xx after the retry budget. Service maps → 503 AiUnavailable.
export const LlmUnavailableError = new LlmError('LlmUnavailable', 503, MSG_UNAVAILABLE);
export function llmUnavailable(data: LlmErrorData = {}): LlmError {
  return new LlmError('LlmUnavailable', 503, MSG_UNAVAILABLE, data);
}

// A 429 after honoring `retry-after` once, or a `retry-after` above the cap. → 503 AiUnavailable.
export const LlmRateLimitedError = new LlmError('LlmRateLimited', 503, MSG_RATE_LIMITED);
export function llmRateLimited(data: LlmErrorData = {}): LlmError {
  return new LlmError('LlmRateLimited', 503, MSG_RATE_LIMITED, data);
}

// A deterministic provider 4xx: bad key, unknown model, invalid schema. NEVER retried (retrying a
// deterministic rejection only multiplies spend and noise) and logged at ERROR level for ops.
export const LlmMisconfiguredError = new LlmError('LlmMisconfigured', 503, MSG_MISCONFIGURED);
export function llmMisconfigured(data: LlmErrorData = {}): LlmError {
  return new LlmError('LlmMisconfigured', 503, MSG_MISCONFIGURED, data);
}

// `status === 'completed'` with no text part, or a body over MAX_OUTPUT_CHARS. The provider is
// HEALTHY (so this does not trip the breaker); its output is unusable. → 502 AiOutputInvalid.
export const LlmOutputInvalidError = new LlmError('LlmOutputInvalid', 502, MSG_OUTPUT_INVALID);
export function llmOutputInvalid(data: LlmErrorData = {}): LlmError {
  return new LlmError('LlmOutputInvalid', 502, MSG_OUTPUT_INVALID, data);
}

// The breaker is open — thrown BEFORE any provider call and, in the service, before any token
// reservation, so an open breaker never touches the budget (ai spec §4.4, §7.3).
export const LlmBreakerOpenError = new LlmError('LlmBreakerOpen', 503, MSG_BREAKER_OPEN);

// Local guard so callers can branch on "did this come from the provider seam?" without importing
// the SDK or matching on strings.
export function isLlmError(err: unknown): err is LlmError {
  return err instanceof LlmError;
}
