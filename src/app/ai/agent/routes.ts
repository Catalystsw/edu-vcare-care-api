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

// Mounted at `/ai/booking-agent` → `/api/ai/booking-agent/*`. Plain literal segments (CLAUDE.md §4):
// Express 5 treats `:` as a parameter introducer, so `/bookings:confirm` would also match
// `/bookingsXconfirm`.
//
// PATIENT-ONLY, deny-by-default — an admin booking on a patient's behalf through a chat assistant
// is exactly the unaudited shadow path this platform does not want.
export const bookingAgentRoutes = Router();

function resolveController(): BookingAgentController {
  return container.resolve<BookingAgentController>(BOOKING_AGENT_CONTROLLER);
}

// POST /ai/booking-agent/messages — one conversational turn.
//
// Order: authenticate (401) → restrictTo (403) → two strict limiters (429/503) → controller. The
// limiters stay in middleware so abusive traffic is rejected before any work; user before IP so one
// account cannot consume the shared IP budget; both FAIL CLOSED.
//
// The token reservation is deliberately NOT here — it lives in the service, after the breaker check,
// so an open breaker never touches the budget.
//
// Shares AI_USER_RPM/AI_IP_RPM with complaint parsing (its own BUCKET, the same numbers), which is
// tight for this surface: one request is a whole multi-call turn.
bookingAgentRoutes.post(
  '/messages',
  authenticate,
  restrictTo('patient'),
  // `agent:rpm`, NOT the `ai:rpm` prefix: an explicit keyPrefix discards the limiter name, so a
  // shared prefix would put the agent and complaint parsing in one bucket.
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

// POST /ai/booking-agent/bookings — the HUMAN CONFIRMATION, and the only place in the module that
// creates a `consultations` row. NO LLM is in this path, so no budget and no breaker apply.
//
// `idempotency({strict: true})` because this IS a booking (CLAUDE.md §10): without it a
// double-tapped Confirm books twice whenever the two requests miss the exclusion constraint. Its
// own limiter bucket, so a long conversation cannot exhaust the allowance for the one request that
// matters.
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
