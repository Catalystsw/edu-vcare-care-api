import {type NextFunction, type Request, type Response, Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {container} from '../../lib/di/container';
import {rateLimit} from '../../lib/http/rate-limit';
import {idempotency} from '../../lib/idempotency/idempotency';
import {toMs} from '../../pkg/utils/time';
import type {HelpArticleController} from './controller/help-article.controller';
import {HELP_TOKENS} from './tokens';

// Help routes (spec §3). Mounted at /help-articles by the parent wiring. Deferred-wiring:
// the controller is resolved LAZILY (per request) so registerHelp(container) can run first,
// regardless of import order. Public reads are unauthenticated; writes are admin-only
// (authenticate → restrictTo('admin')) and idempotent (non-strict, CLAUDE.md §10).
export const helpRoutes = Router();

function controller(): HelpArticleController {
  return container.resolve<HelpArticleController>(HELP_TOKENS.HelpArticleController);
}

helpRoutes.get(
  '/',
  rateLimit('help-articles', {windowMs: toMs(1, 'm'), max: 60, keyBy: 'ip'}),
  (req: Request, res: Response, next: NextFunction) => controller().list(req, res, next),
);

helpRoutes.post(
  '/',
  authenticate,
  restrictTo('admin'),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => controller().create(req, res, next),
);

helpRoutes.get('/:id', (req: Request, res: Response, next: NextFunction) =>
  controller().getOne(req, res, next),
);

helpRoutes.patch(
  '/:id',
  authenticate,
  restrictTo('admin'),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => controller().update(req, res, next),
);

helpRoutes.delete(
  '/:id',
  authenticate,
  restrictTo('admin'),
  idempotency(),
  (req: Request, res: Response, next: NextFunction) => controller().remove(req, res, next),
);
