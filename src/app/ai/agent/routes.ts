import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../../lib/auth/authenticate';
import {restrictTo} from '../../../lib/auth/restrict-to';
import {env} from '../../../lib/config/env';
import {container} from '../../../lib/di/container';
import {rateLimitStrict} from '../../../lib/http/rate-limit-strict';
import {idempotency} from '../../../lib/idempotency/idempotency';
import {toMs} from '../../../pkg/utils/time';
import type {BookingAgentController} from './controller/booking-agent.controller';
import {BOOKING_AGENT_CONTROLLER} from './tokens';

// Mounted at `/ai/booking-agent` by src/app/ai/routes.ts → `/api/ai/booking-agent/*`.
//
// PATH NAMING: both segments are plain literals — no route parameters, nothing to escape. Express 5
// (path-to-regexp v8) treats `:` as a PARAMETER introducer, so a custom-method form like
// `/bookings:confirm` would compile to a pattern that also matches `/bookingsXconfirm`. Plural
// nouns, per CLAUDE.md §4.
//
// PATIENT-ONLY, deny-by-default. Doctors and admins are excluded: this is a patient's own booking
// flow, and an admin booking on a patient's behalf through a chat assistant is exactly the
// unaudited-shadow-path this platform does not want. 403 from `restrictTo` is a ROLE denial on a
// caller-scoped surface, which leaks nothing about any specific resource.
export const bookingAgentRoutes = Router();

function resolveController(): BookingAgentController {
  return container.resolve<BookingAgentController>(BOOKING_AGENT_CONTROLLER);
}

// POST /ai/booking-agent/messages — one conversational turn.
//
// Middleware order is load-bearing:
//   1. authenticate                -> 401
//   2. restrictTo('patient')       -> 403
//   3-4. rateLimitStrict x2        -> 429 (+Retry-After) | 503. ADMISSION control stays in
//        middleware so abusive traffic is rejected before ANY work, and before the token
//        reservation in particular. The user layer runs first so one abusive account is stopped on
//        its own key rather than consuming the shared IP budget. Both FAIL CLOSED: a surface that
//        can run four provider calls per request must not become unmetered when Redis blinks.
//   5. controller
//
// The TOKEN RESERVATION is deliberately NOT here — it lives in the service, after the kill switch
// and the breaker check, so an open breaker never touches the budget.
//
// The RPM here is tighter than every other AI surface (default 6/min): one request is a whole
// multi-call turn, so this limiter is the real spend valve.
bookingAgentRoutes.post(
  '/messages',
  authenticate,
  restrictTo('patient'),
  // `agent:rpm`, NOT a shared AI prefix. rateLimitStrict builds its key as `<keyPrefix>:<bucket>`
  // and an explicit keyPrefix DISCARDS the limiter name, so sharing a prefix with complaint parsing
  // would put both endpoints in one bucket and let the tighter cap silently govern both.
  rateLimitStrict('agent-message-user', {
    windowMs: toMs(1, 'm'),
    max: env.ai.userRpm,
    keyBy: 'user',
    keyPrefix: 'agent:rpm',
  }),
  rateLimitStrict('agent-message-ip', {
    windowMs: toMs(1, 'm'),
    max: env.ai.ipRpm,
    keyBy: 'ip',
    keyPrefix: 'agent:rpm',
  }),
  (req: Request, res: Response, next: NextFunction) => resolveController().sendMessage(req, res, next),
);

// POST /ai/booking-agent/bookings — the HUMAN CONFIRMATION. This is the state-changing endpoint,
// and it is the one place in the module where a `consultations` row is created.
//
// `idempotency({strict: true})` is MANDATORY here and nowhere else in the module: CLAUDE.md §10
// requires a client `Idempotency-Key` on booking, and this endpoint IS a booking. Without it a
// double-tapped "Confirm" — or a client retry after a timeout — books twice whenever the two
// requests do not collide on the exclusion constraint.
//
// It carries its OWN rate limit rather than inheriting the message limiter's: a patient may send
// many messages and confirm once, so sharing a bucket would let a long conversation exhaust the
// allowance for the one request that actually matters.
//
// No token budget and no breaker apply — NO LLM IS IN THIS PATH.
bookingAgentRoutes.post(
  '/bookings',
  authenticate,
  restrictTo('patient'),
  rateLimitStrict('agent-confirm-user', {
    windowMs: toMs(1, 'm'),
    max: env.ai.userRpm,
    keyBy: 'user',
    keyPrefix: 'agent:confirm:rpm',
  }),
  idempotency({strict: true}),
  (req: Request, res: Response, next: NextFunction) => resolveController().confirmBooking(req, res, next),
);
