import {type NextFunction, type Request, type Response, Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {container} from '../../lib/di/container';
import {idempotency} from '../../lib/idempotency/idempotency';
import type {SpecialtiesController} from './controller/specialty.controller';
import {SPECIALTIES_TOKENS} from './tokens';

// Specialties routes (spec §3). Mounted at /specialties by the parent wiring. Deferred-wiring:
// the controller is resolved LAZILY (per request) so registerSpecialties(container) can run
// first, regardless of import order. The GET list is public (unauthenticated, spec §3.1);
// writes are admin-only (authenticate → restrictTo('admin')) and idempotent (non-strict,
// CLAUDE.md §10; PATCH also carries it per §10 despite the contract listing it only on POST).
export const specialtiesRoutes = Router();

function controller(): SpecialtiesController {
  return container.resolve<SpecialtiesController>(SPECIALTIES_TOKENS.SpecialtiesController);
}

specialtiesRoutes.get('/', (req: Request, res: Response, next: NextFunction) =>
  controller().list(req, res, next),
);

specialtiesRoutes.post(
  '/',
  authenticate,
  restrictTo('admin'),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => controller().create(req, res, next),
);

specialtiesRoutes.patch(
  '/:id',
  authenticate,
  restrictTo('admin'),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => controller().update(req, res, next),
);
