import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {container} from '../../lib/di/container';
import {idempotency} from '../../lib/idempotency/idempotency';
import type {RecordsController} from './controller/records.controller';
import {RECORDS_CONTROLLER} from './tokens';

// Records routes (spec §3). Mounted by the central reconciler AFTER `registerRecords` has bound the
// controller: `recordsRoutes` at `/records`, `consultationRecordRoutes` at `/consultations`. Every
// route is authenticated; role + server-side ownership are resolved in the service (never from
// client input) — writes/amendments/attachments are structurally assigned-doctor-only. Writes run
// the non-strict idempotency middleware (CLAUDE.md §10; spec §3 — header optional). The controller
// is resolved lazily per request so importing this module never precedes `registerRecords` in boot.
//
// SECURITY NOTE: `upload-url` is an abuse-prone write; the platform rate limiter (spec §6) is
// applied here once the shared limiter middleware lands in lib/ (not yet present — same posture as
// doctors `upload-url`). See the WIRING MANIFEST.

function resolveController(): RecordsController {
  return container.resolve<RecordsController>(RECORDS_CONTROLLER);
}

// ── `/records` sub-tree ──────────────────────────────────────────────────────────────────────
export const recordsRoutes = Router();

recordsRoutes.get('/:id', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().detail(req, res, next),
);

recordsRoutes.patch(
  '/:id',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().update(req, res, next),
);

recordsRoutes.get('/:id/amendments', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().amendments(req, res, next),
);

recordsRoutes.post(
  '/:id/attachments/upload-url',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().uploadUrl(req, res, next),
);

recordsRoutes.post(
  '/:id/attachments',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().addAttachment(req, res, next),
);

recordsRoutes.delete(
  '/:id/attachments/:aid',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().removeAttachment(req, res, next),
);

// ── `/consultations/:id/record` (create) ─────────────────────────────────────────────────────
// A separate router mounted at `/consultations` alongside the consultations module's own router.
// `POST /:id/record` does not collide with any consultations path.
export const consultationRecordRoutes = Router();

consultationRecordRoutes.post(
  '/:id/record',
  authenticate,
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => resolveController().create(req, res, next),
);
