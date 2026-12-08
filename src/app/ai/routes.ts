import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {env} from '../../lib/config/env';
import {container} from '../../lib/di/container';
import {rateLimitStrict} from '../../lib/http/rate-limit-strict';
import {idempotency} from '../../lib/idempotency/idempotency';
import {toMs} from '../../pkg/utils/time';
import type {AiController} from './controller/ai.controller';
import {bookingAgentRoutes} from './agent/routes';
import {icd10Routes} from './icd10/routes';
import {AI_CONTROLLER} from './tokens';

// AI routes (ai spec §3.1). Mounted at `/ai` in src/routes.ts.
//
// PATIENT-ONLY, deny-by-default: complaint parsing is a patient discovery surface. Admins are
// excluded because the data is health-adjacent, and doctors have no Phase-2a use case. A non-patient
// role gets 403 from `restrictTo` — a ROLE denial on a caller-scoped collection, which leaks nothing
// about any specific resource (contrast the 404-not-403 rule for clinical records).
//
// PATH NAMING: both paths are plain literal segments with NO route parameters and NO escaping. The
// custom-method form `POST /ai/complaints:parse` was rejected: CLAUDE.md §4 mandates plural-noun
// routes, and Express 5 (path-to-regexp v8) treats `:` as a PARAMETER introducer — the unescaped
// '/complaints:parse' compiles to /^(?:\/complaints([^\/]+))(?:\/$)?$/i and therefore matches
// `/complaintsXparse`. '/complaint-parses' needs no escape anywhere.
//
// The controller is resolved LAZILY per request, so importing this module never has to precede
// `registerAi` in boot order.

function resolveController(): AiController {
  return container.resolve<AiController>(AI_CONTROLLER);
}

export const aiRoutes = Router();

// Phase-2b ICD-10 semantic search (ADR 0013), mounted FIRST so `/ai/icd10/search` resolves in the
// sub-router. There is no ambiguity to resolve — `/icd10` collides with neither literal path below
// — but mounting it ahead of them keeps the intent unambiguous.
//
// It carries its OWN role guard (doctor + admin) rather than inheriting one, which is exactly why
// the parent's `restrictTo('patient')` is applied PER ROUTE below and never router-wide: the two
// surfaces under `/ai` deliberately serve opposite audiences.
aiRoutes.use('/icd10', icd10Routes);

// Phase-2d booking agent (tool calling). Mounted alongside `/icd10` and, like it, carrying its OWN
// role guard — PATIENT-only, the exact opposite of ICD-10's doctor+admin audience. That opposition
// is why `restrictTo` is applied PER ROUTE throughout this file and never router-wide.
aiRoutes.use('/booking-agent', bookingAgentRoutes);

// Middleware order is load-bearing:
//   1. authenticate            -> 401
//   2. restrictTo('patient')   -> 403
//   3-4. rateLimitStrict x2    -> 429 (+ Retry-After) | 503 RateLimiterUnavailable — ADMISSION
//        control stays in middleware so abusive traffic is rejected before ANY work. The user layer
//        runs first so a single abusive account is stopped on its own key rather than consuming the
//        shared IP budget. Both FAIL CLOSED: an endpoint that spends money must not become unmetered
//        when Redis blinks.
//   5. idempotency()           -> replays a cached 2xx for a repeated Idempotency-Key. NON-STRICT:
//        the header is honored when supplied but not required — parsing is advisory and not
//        state-changing in the booking sense, and the content-hash cache already prevents duplicate
//        spend. `strict: true` stays reserved for booking/reschedule/cancel (CLAUDE.md §10).
//   6. controller
//
// The TOKEN RESERVATION is deliberately NOT here: it lives in the service, after the kill switch,
// breaker and content-hash lookup. A reservation taken in middleware in front of `idempotency()` is
// never reconciled when a cached response is replayed, so the daily budget would drift down
// permanently (ai spec §3.1).
aiRoutes.post(
  '/complaint-parses',
  authenticate,
  restrictTo('patient'),
  rateLimitStrict('ai-parse-user', {
    windowMs: toMs(1, 'm'),
    max: env.ai.userRpm,
    keyBy: 'user',
    keyPrefix: 'ai:rpm',
  }),
  rateLimitStrict('ai-parse-ip', {
    windowMs: toMs(1, 'm'),
    max: env.ai.ipRpm,
    keyBy: 'ip',
    keyPrefix: 'ai:rpm',
  }),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().parseComplaint(req, res, next),
);

// Read-only own history. No rate limiter and no idempotency: it spends nothing at the provider and
// changes no state.
aiRoutes.get(
  '/inferences',
  authenticate,
  restrictTo('patient'),
  (req: Request, res: Response, next: NextFunction) => resolveController().listInferences(req, res, next),
);
