import {type NextFunction, type Request, type Response, Router} from 'express';
import {container} from '../../lib/di/container';
import {rateLimit} from '../../lib/http/rate-limit';
import {toMs} from '../../pkg/utils/time';
import type {DoctorsDiscoveryController} from './controller/doctors-discovery.controller';
import {DOCTORS_DISCOVERY_TOKENS} from './tokens';

// Public discovery routes (spec §3). Mounted at /doctors by the parent wiring — AFTER the US1
// onboarding `doctorsRoutes` (which owns `/apply` + `/me*`) and AFTER `schedulesRoutes` at
// `/doctors/me`, so this router is the fall-through that captures the public search (`GET /`),
// detail (`GET /:id`) and slots (`GET /:id/slots`). See the WIRING MANIFEST for the exact ordering.
//
// All three routes are PUBLIC (unauthenticated, security:[]). The abuse-prone search and the
// compute-heavy slots route sit behind the shared IP-keyed rate limiter (spec §6, CLAUDE.md §14 →
// 429 TooManyRequests); the plain detail read is left unlimited.
//
// The controller is resolved LAZILY (per request) so `registerDoctorsDiscovery(container)` can run
// first regardless of import order (tsyringe returns the same singleton each call).
export const doctorsDiscoveryRoutes = Router();

function controller(): DoctorsDiscoveryController {
  return container.resolve<DoctorsDiscoveryController>(
    DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryController,
  );
}

doctorsDiscoveryRoutes.get(
  '/',
  rateLimit('doctor-search', {windowMs: toMs(1, 'm'), max: 60, keyBy: 'ip'}),
  (req: Request, res: Response, next: NextFunction) => controller().search(req, res, next),
);

doctorsDiscoveryRoutes.get(
  '/:id/slots',
  rateLimit('doctor-slots', {windowMs: toMs(1, 'm'), max: 30, keyBy: 'ip'}),
  (req: Request, res: Response, next: NextFunction) => controller().getSlots(req, res, next),
);

doctorsDiscoveryRoutes.get('/:id', (req: Request, res: Response, next: NextFunction) =>
  controller().getById(req, res, next),
);
