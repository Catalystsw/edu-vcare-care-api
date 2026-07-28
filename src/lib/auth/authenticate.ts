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

    // Identity signs sub=String(id) and user_id=<numeric internal id> (decision #1).
    // Care keys doctor_profiles.user_id and the /internal surface on that numeric id.
    const rawId = claims.sub ?? (claims.user_id != null ? String(claims.user_id) : undefined);
    const userId = Number(rawId);
    if (!rawId || !Number.isInteger(userId) || userId <= 0 || !claims.role || !claims.status) {
      return next(InvalidTokenError);
    }

    req.user = {
      userId,
      role: String(claims.role),
      status: String(claims.status),
    };
    next();
  } catch {
    next(InvalidTokenError);
  }
}
