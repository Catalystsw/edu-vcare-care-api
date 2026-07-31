import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../../lib/auth/authenticate';
import {restrictTo} from '../../../lib/auth/restrict-to';
import {env} from '../../../lib/config/env';
import {container} from '../../../lib/di/container';
import {rateLimitStrict} from '../../../lib/http/rate-limit-strict';
import {toMs} from '../../../pkg/utils/time';
import type {Icd10Controller} from './controller/icd10.controller';
import {ICD10_CONTROLLER} from './tokens';

// Mounted at `/ai/icd10` by src/app/ai/routes.ts → `/api/ai/icd10/search`. The controller resolves
// lazily per request, so importing this never has to precede `registerIcd10` in boot order.
export const icd10Routes = Router();

// Order: authenticate (401) → restrictTo (403) → two strict limiters (429/503) → controller.
//
// DOCTOR + ADMIN, deny-by-default. Doctors are the users — this is a coding aid for writing up a
// completed consultation. Admins are included because the ICD-10 catalog is PUBLIC REFERENCE DATA,
// not clinical content, so it discloses nothing about a patient and does not touch the
// admins-never-read-clinical-notes rule. PATIENTS ARE EXCLUDED: a diagnosis-code picker invites
// self-diagnosis. 403 (not 404) is right here — the 404-not-403 rule covers cross-OWNER access to a
// sensitive resource, and this resource has no owner.
//
// No idempotency middleware (a GET writes nothing) and no audit write (it touches no record).
// Both limiters FAIL CLOSED: an endpoint that can spend money must not become unmetered when Redis
// blinks. The user layer runs first so one abusive account cannot consume the shared IP budget.
// POST /ai/icd10/ask — the Phase-2c RAG layer (docs/icd10/spec.md §5b).
//
// Same guard chain as /search, with a TIGHTER rate limit: every call reaches the provider (there is
// no answer cache) and spends ~100x the tokens of a search, so this limiter is the real spend valve.
//
// No idempotency middleware: nothing is written, so there is nothing to replay.
icd10Routes.post(
  '/ask',
  authenticate,
  restrictTo('doctor', 'admin'),
  // `icd10:ask:rpm`, NOT `icd10:rpm`. rateLimitStrict builds its key as `<keyPrefix>:<bucket>` and
  // an explicit keyPrefix DISCARDS the limiter name (lib/http/rate-limit-strict.ts), so sharing the
  // search prefix would put both endpoints in one bucket: ten searches would consume the entire ask
  // allowance, and the tighter of the two caps would silently govern both.
  rateLimitStrict('icd10-ask-user', {
    windowMs: toMs(1, 'm'),
    max: env.icd10.askUserRpm,
    keyBy: 'user',
    keyPrefix: 'icd10:ask:rpm',
  }),
  rateLimitStrict('icd10-ask-ip', {
    windowMs: toMs(1, 'm'),
    max: env.icd10.ipRpm,
    keyBy: 'ip',
    keyPrefix: 'icd10:ask:rpm',
  }),
  (req: Request, res: Response, next: NextFunction) =>
    container.resolve<Icd10Controller>(ICD10_CONTROLLER).ask(req, res, next),
);

icd10Routes.get(
  '/search',
  authenticate,
  restrictTo('doctor', 'admin'),
  rateLimitStrict('icd10-search-user', {
    windowMs: toMs(1, 'm'),
    max: env.icd10.userRpm,
    keyBy: 'user',
    keyPrefix: 'icd10:rpm',
  }),
  rateLimitStrict('icd10-search-ip', {
    windowMs: toMs(1, 'm'),
    max: env.icd10.ipRpm,
    keyBy: 'ip',
    keyPrefix: 'icd10:rpm',
  }),
  (req: Request, res: Response, next: NextFunction) =>
    container.resolve<Icd10Controller>(ICD10_CONTROLLER).searchCodes(req, res, next),
);
