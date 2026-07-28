import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {container} from '../../lib/di/container';
import {idempotency} from '../../lib/idempotency/idempotency';
import type {SchedulesController} from './controller/schedules.controller';
import {SCHEDULES_CONTROLLER} from './tokens';

// Schedules self-service routes (spec §3). Mounted at /doctors/me in src/routes.ts by the central
// reconciler after `registerSchedules` has bound the controller into the container. Every route is
// authenticated; ownership is resolved server-side in the service (no owner id in the path). Writes
// run the NON-strict idempotency middleware (CLAUDE.md §10; spec §3 — header optional).
//
// The controller is resolved lazily per request so importing this module never precedes
// `registerSchedules` in the boot sequence (tsyringe returns the same singleton each call).
export const schedulesRoutes = Router();

function resolveController(): SchedulesController {
  return container.resolve<SchedulesController>(SCHEDULES_CONTROLLER);
}

// ---- working-hours ----
schedulesRoutes.get('/working-hours', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getWorkingHours(req, res, next),
);
schedulesRoutes.put(
  '/working-hours',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().replaceWorkingHours(req, res, next),
);

// ---- exceptions ----
schedulesRoutes.get('/exceptions', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().listExceptions(req, res, next),
);
schedulesRoutes.post(
  '/exceptions',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().createException(req, res, next),
);
schedulesRoutes.delete(
  '/exceptions/:id',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().deleteException(req, res, next),
);

// ---- consultation-types ----
schedulesRoutes.get(
  '/consultation-types',
  authenticate,
  (req: Request, res: Response, next: NextFunction) => resolveController().listConsultationTypes(req, res, next),
);
schedulesRoutes.post(
  '/consultation-types',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().createConsultationType(req, res, next),
);
schedulesRoutes.patch(
  '/consultation-types/:id',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().updateConsultationType(req, res, next),
);
