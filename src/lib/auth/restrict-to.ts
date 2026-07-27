import type {NextFunction, Request, Response} from 'express';
import {ForbiddenError, NotAuthenticatedError} from './errors';

// Simple role guard (CLAUDE.md §14, deny-by-default). Must run AFTER
// `authenticate`. 401 if unauthenticated, 403 unless the verified role is in
// the allowed list. Ownership checks are resolved server-side per endpoint,
// never from client input.
export function restrictTo(...roles: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(NotAuthenticatedError);
    }
    if (!roles.includes(req.user.role)) {
      return next(ForbiddenError);
    }
    next();
  };
}
