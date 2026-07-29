import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {container} from '../../lib/di/container';
import {rateLimit} from '../../lib/http/rate-limit';
import {idempotency} from '../../lib/idempotency/idempotency';
import {toMs} from '../../pkg/utils/time';
import type {DoctorsController} from './controller/doctors.controller';
import {DOCTORS_CONTROLLER} from './tokens';

// Doctors onboarding + self-service routes (spec §3). Mounted at /doctors in src/routes.ts by
// the central reconciler after `registerDoctors` has bound the controller into the container.
// Every route is authenticated; ownership is resolved server-side in the service (no :id param).
// Writes run the non-strict idempotency middleware (CLAUDE.md §10; spec §3 — header optional).
//
// The controller is resolved lazily per request so importing this module never precedes
// `registerDoctors` in the boot sequence (tsyringe returns the same singleton each call).
export const doctorsRoutes = Router();

function resolveController(): DoctorsController {
  return container.resolve<DoctorsController>(DOCTORS_CONTROLLER);
}

// apply + upload-url are abuse-prone writes; the shared user-keyed rate limiter (spec §6, CLAUDE.md
// §14) sits after `authenticate` (so the bucket is the verified subject) and before idempotency.
doctorsRoutes.post(
  '/apply',
  authenticate,
  rateLimit('doctor-apply', {windowMs: toMs(1, 'h'), max: 10, keyBy: 'user'}),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().apply(req, res, next),
);

doctorsRoutes.get('/me', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getMe(req, res, next),
);

doctorsRoutes.patch('/me', authenticate, idempotency(), (req: Request, res: Response, next: NextFunction) =>
  resolveController().updateMe(req, res, next),
);

doctorsRoutes.post(
  '/me/documents/upload-url',
  authenticate,
  rateLimit('doctor-upload-url', {windowMs: toMs(1, 'm'), max: 20, keyBy: 'user'}),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().createUploadUrl(req, res, next),
);

doctorsRoutes.post(
  '/me/documents',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().recordDocument(req, res, next),
);

doctorsRoutes.get('/me/application', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getApplication(req, res, next),
);
