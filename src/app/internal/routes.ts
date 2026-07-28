import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {container} from '../../lib/di/container';
import {requireServiceToken} from '../../lib/service-auth/require-service-token';
import type {InternalController} from './controller/internal.controller';
import {INTERNAL_TOKENS} from './tokens';

// Care's ONLY outward S2S surface (internal spec §3). Mounted at `/internal` — OUTSIDE the `/api`
// prefix — by the central reconciler in src/routes.ts, so it is network-isolated and unreachable
// from the public internet (defense-in-depth on top of the guard). Every route runs
// `requireServiceToken` (service token ONLY; user cookies/tokens are rejected). No idempotency
// (read), no pagination (single resource), no user RBAC (there is no end user).
//
// The controller is resolved lazily per request so importing this module never precedes
// `registerInternal` in the boot sequence (tsyringe returns the same singleton each call).
export const internalRoutes = Router();

function resolveController(): InternalController {
  return container.resolve<InternalController>(INTERNAL_TOKENS.InternalController);
}

internalRoutes.get(
  '/doctors/:userId/summary',
  requireServiceToken,
  (req: Request, res: Response, next: NextFunction) => resolveController().getDoctorSummary(req, res, next),
);
