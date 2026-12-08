import {AppError} from '../../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9). The name IS the wire-level `code`, and every message
// is a FIXED CONSTANT — the errorHandler prints `err.message`, so interpolating a patient message,
// a doctor bio or a provider error would be a text-leak channel (ADR 0011).

// The sub-module's own kill switch, checked FIRST: no Redis, no DB, no provider call.
export const AgentDisabledError = new AppError(
  'BookingAgentDisabled',
  503,
  'The booking assistant is disabled',
);

// Provider down/timeout/429/misconfigured/breaker-open. ONE code: the caller can do nothing
// differently for any of them, and splitting them leaks provider internals.
export const AgentUnavailableError = new AppError(
  'BookingAgentUnavailable',
  503,
  'The booking assistant is temporarily unavailable',
);

// NOTE: there are deliberately NO budget/quota error constants here. The module reuses the `ai`
// module's spend guard (AI_SPEND_GUARD), so a rejected turn surfaces that guard's own codes —
// `AiSpendGuardUnavailable`, `AiGlobalTokenBudgetExceeded`, `AiDailyTokenBudgetExceeded`. Defining
// parallel constants that nothing throws would document a budget separation that does not exist.

// The model declined, or the provider content-filtered the turn.
export const AgentRefusedError = new AppError(
  'BookingAgentRefused',
  422,
  'The request could not be processed',
);

// A healthy provider producing something unusable. 502 — a model failure is not a client error.
export const AgentOutputInvalidError = new AppError(
  'BookingAgentOutputInvalid',
  502,
  'The booking assistant returned an unusable response',
);

// The loop hit a cap without reaching an answer. Its own code because the operator response is a
// prompt or cap-tuning fix, not a provider incident.
export const AgentLoopExhaustedError = new AppError(
  'BookingAgentLoopExhausted',
  502,
  'The booking assistant could not complete this request',
);

// ── Session / proposal ────────────────────────────────────────────────────────────────────────

// Unknown, expired, or SOMEONE ELSE'S — 404 for all three, because a 403 for "exists but not
// yours" would confirm a guessed id is live (CLAUDE.md §15).
export const AgentSessionNotFoundError = new AppError(
  'BookingAgentSessionNotFound',
  404,
  'Conversation not found',
);

// Expired, or not the session's live proposal. Also 404, same reasoning.
export const AgentProposalNotFoundError = new AppError(
  'BookingAgentProposalNotFound',
  404,
  'That booking offer is no longer available',
);

// Valid when made, not valid now (the slot start has passed). 409 — re-ask, do not retry. A slot
// TAKEN meanwhile surfaces as booking's own 409: the exclusion constraint stays the sole arbiter.
export const AgentProposalStaleError = new AppError(
  'BookingAgentProposalStale',
  409,
  'That booking offer is no longer valid',
);
