import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {container} from '../../lib/di/container';
import {rateLimit} from '../../lib/http/rate-limit';
import {idempotency} from '../../lib/idempotency/idempotency';
import {toMs} from '../../pkg/utils/time';
import type {ConsultationsController} from './controller/consultations.controller';
import {CONSULTATIONS_CONTROLLER} from './tokens';

// Consultations routes (spec §3). Mounted at /consultations in src/routes.ts by the central
// reconciler after `registerConsultations` has bound the controller. Every route is authenticated;
// ownership/participation is resolved server-side in the service (never from client input). Money-/
// slot-critical writes (book/reschedule/cancel) run strict idempotency (header required); lifecycle
// transitions run the non-strict middleware (CLAUDE.md §10). The controller is resolved lazily per
// request so importing this module never precedes `registerConsultations` in the boot sequence.
export const consultationsRoutes = Router();

function resolveController(): ConsultationsController {
  return container.resolve<ConsultationsController>(CONSULTATIONS_CONTROLLER);
}

// ---- booking + lists ----
consultationsRoutes.post(
  '/',
  authenticate,
  restrictTo('patient'),
  rateLimit('consultation-book', {windowMs: toMs(1, 'm'), max: 20, keyBy: 'user'}),
  idempotency({strict: true}),
  (req: Request, res: Response, next: NextFunction) => resolveController().create(req, res, next),
);
consultationsRoutes.get('/', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().list(req, res, next),
);

// Static list paths BEFORE the `/:id` param route so they are not captured as an id.
consultationsRoutes.get(
  '/waiting-room',
  authenticate,
  restrictTo('doctor'),
  (req: Request, res: Response, next: NextFunction) => resolveController().waitingRoom(req, res, next),
);
consultationsRoutes.get(
  '/calendar',
  authenticate,
  restrictTo('doctor'),
  (req: Request, res: Response, next: NextFunction) => resolveController().calendar(req, res, next),
);

consultationsRoutes.get('/:id', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().detail(req, res, next),
);

// ---- lifecycle PATCHes ----
consultationsRoutes.patch(
  '/:id/reschedule',
  authenticate,
  idempotency({strict: true}),
  (req: Request, res: Response, next: NextFunction) => resolveController().reschedule(req, res, next),
);
consultationsRoutes.patch(
  '/:id/cancel',
  authenticate,
  idempotency({strict: true}),
  (req: Request, res: Response, next: NextFunction) => resolveController().cancel(req, res, next),
);
consultationsRoutes.patch(
  '/:id/meeting-link',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().setMeetingLink(req, res, next),
);
consultationsRoutes.patch(
  '/:id/join',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().join(req, res, next),
);
consultationsRoutes.patch(
  '/:id/start',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().start(req, res, next),
);
consultationsRoutes.patch(
  '/:id/complete',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().complete(req, res, next),
);
consultationsRoutes.patch(
  '/:id/no-show',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().noShow(req, res, next),
);
