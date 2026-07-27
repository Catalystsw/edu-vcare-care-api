import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {env} from '../config/env';
import {InvalidTokenError, NotAuthenticatedError} from './errors';
import type {AccessTokenClaims} from './types';

// Verify the access-token cookie LOCALLY with Identity's RS256 public key
// (CLAUDE.md §1, §14). Care never signs — it only validates. On success,
// populates req.user = { userId, role, status } from the verified claims.
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const token = req.cookies?.access_token as string | undefined;
  if (!token) {
    return next(NotAuthenticatedError);
  }

  try {
    const claims = jwt.verify(token, env.jwt.accessPublicKey, {
      algorithms: ['RS256'],
    }) as AccessTokenClaims;

    const userId = claims.sub ?? claims.userId;
    if (!userId || !claims.role || !claims.status) {
      return next(InvalidTokenError);
    }

    req.user = {
      userId: String(userId),
      role: String(claims.role),
      status: String(claims.status),
    };
    next();
  } catch {
    next(InvalidTokenError);
  }
}
