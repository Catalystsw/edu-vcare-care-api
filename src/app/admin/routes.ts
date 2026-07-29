import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {container} from '../../lib/di/container';
import {idempotency} from '../../lib/idempotency/idempotency';
import type {AdminController} from './controller/admin.controller';
import {ADMIN_CONTROLLER} from './tokens';

// Admin verification & suspension routes (spec §3). Mounted at /admin in src/routes.ts by the
// central reconciler after `registerAdmin` has bound the controller. EVERY route is
// authenticate → restrictTo('admin') (deny-by-default, role from the verified JWT; spec §6). The
// three PATCHes run the non-strict idempotency middleware (CLAUDE.md §10; header optional).
//
// The controller is resolved lazily per request so importing this module never precedes
// `registerAdmin` in the boot sequence (tsyringe returns the same singleton each call).
export const adminRoutes = Router();

function resolveController(): AdminController {
  return container.resolve<AdminController>(ADMIN_CONTROLLER);
}

const admin = [authenticate, restrictTo('admin')] as const;

adminRoutes.get('/applications', ...admin, (req: Request, res: Response, next: NextFunction) =>
  resolveController().listApplications(req, res, next),
);

adminRoutes.get('/applications/:id', ...admin, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getApplication(req, res, next),
);

adminRoutes.patch(
  '/applications/:id/approve',
  ...admin,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().approve(req, res, next),
);

adminRoutes.patch(
  '/applications/:id/reject',
  ...admin,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().reject(req, res, next),
);

adminRoutes.patch(
  '/doctors/:id/suspend',
  ...admin,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().suspend(req, res, next),
);
