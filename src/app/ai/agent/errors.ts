import {AppError} from '../../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9). The name IS the wire-level `code`.
//
// Every message is a FIXED CONSTANT — never interpolated with the patient's message, a doctor bio,
// model prose, or a provider error. The global errorHandler prints `err.message`, so interpolation
// would be a text-leak channel (ADR 0011 applies to a chat message exactly as it does to a
// complaint).

// The sub-module's own kill switch, independent of AI_ENABLED and of both ICD-10 switches. Checked
// FIRST: no Redis, no DB, no provider call, no row.
export const AgentDisabledError = new AppError(
  'BookingAgentDisabled',
  503,
  'The booking assistant is disabled',
);

// Provider down, timed out, rate-limited, misconfigured, or breaker open. ONE code deliberately:
// the caller can do nothing differently for any of them, and splitting them leaks provider
// internals.
export const AgentUnavailableError = new AppError(
  'BookingAgentUnavailable',
  503,
  'The booking assistant is temporarily unavailable',
);

// Redis unreachable at reserve — FAIL CLOSED (ADR 0012). An unmetered agent that can run four
// provider calls per request is markedly worse than an unavailable one.
export const AgentSpendGuardUnavailableError = new AppError(
  'BookingAgentSpendGuardUnavailable',
  503,
  'The booking assistant spend guard is unavailable',
);

// A platform cap, not the caller's fault — 503, not 429.
export const AgentGlobalTokenBudgetExceededError = new AppError(
  'BookingAgentGlobalTokenBudgetExceeded',
  503,
  'Booking assistant daily capacity reached',
);

// The caller's own quota — 429, retry tomorrow, with Retry-After to UTC midnight.
export const AgentDailyTokenBudgetExceededError = new AppError(
  'BookingAgentDailyTokenBudgetExceeded',
  429,
  'Daily booking assistant limit reached',
);

// The model declined, or the provider content-filtered the turn.
export const AgentRefusedError = new AppError(
  'BookingAgentRefused',
  422,
  'The request could not be processed',
);

// A healthy provider producing something unusable — a truncated turn, neither a tool call nor
// usable text, an oversize reply. 502: a model failure is not a client error and must not read as
// a 400.
export const AgentOutputInvalidError = new AppError(
  'BookingAgentOutputInvalid',
  502,
  'The booking assistant returned an unusable response',
);

// The loop hit its model-call or tool-call ceiling without reaching an answer. Its OWN code rather
// than a generic 502, because the operator response is completely different: this is a prompt or a
// cap-tuning problem, not a provider incident.
export const AgentLoopExhaustedError = new AppError(
  'BookingAgentLoopExhausted',
  502,
  'The booking assistant could not complete this request',
);

// ── Session / proposal ────────────────────────────────────────────────────────────────────────

// An unknown, expired, or SOMEONE ELSE'S session. Deliberately 404 for all three: a distinct 403
// for "exists but not yours" would confirm that a guessed session id is live (CLAUDE.md §15 —
// 404-not-403 on cross-owner access).
export const AgentSessionNotFoundError = new AppError(
  'BookingAgentSessionNotFound',
  404,
  'Conversation not found',
);

// The proposal id does not match the session's live proposal, or it expired. Also 404 — same
// reasoning, and a client that sees it should simply ask the assistant again.
export const AgentProposalNotFoundError = new AppError(
  'BookingAgentProposalNotFound',
  404,
  'That booking offer is no longer available',
);

// The proposal was valid when made and is not valid now — the doctor stopped accepting patients,
// the type was retired, or the slot start has passed. 409: the client should re-ask, not retry.
// A slot taken by someone else in the meantime surfaces as booking's own 409 SlotUnavailable,
// because the exclusion constraint — never this check — remains the sole overlap arbiter.
export const AgentProposalStaleError = new AppError(
  'BookingAgentProposalStale',
  409,
  'That booking offer is no longer valid',
);
