import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {env} from '../config/env';
import {logger} from '../logger/logger';
import {InvalidServiceTokenError} from './errors';
import type {ServiceTokenClaims} from './types';

const BEARER_PREFIX = 'Bearer ';

// Guard for Care's /internal/* surface — the callee half of the S2S trust model (CLAUDE.md §14,
// `cross-service-integration` skill). The mirror of `lib/auth/authenticate` but for the
// `Authorization: Bearer` SERVICE token minted by Identity, verified with Identity's SERVICE
// public key. Deny-by-default: every failure maps to a single non-revealing 401
// (InvalidServiceToken). NEVER logs the token/signature — only a reason code + correlationId.
//
// User tokens are rejected: an Identity USER access token verifies (if the key matched) but lacks
// the `type:'service'` marker, so step 3 refuses it. User tokens also travel as an httpOnly
// cookie, never in this header, so a user cannot even reach step 2 with their normal credential.
export function requireServiceToken(req: Request, _res: Response, next: NextFunction): void {
  const reject = (reason: string): void => {
    logger.warn('service token rejected', {reason, correlationId: req.correlationId});
    next(InvalidServiceTokenError);
  };

  // 1. Require the `Bearer <token>` scheme in the Authorization header.
  const header = req.headers.authorization;
  if (!header || !header.startsWith(BEARER_PREFIX)) {
    return reject('missing_bearer');
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  if (!token) {
    return reject('empty_token');
  }

  let claims: ServiceTokenClaims;
  try {
    // 2. Verify signature + expiry with RS256 ONLY — never `none`/HS256.
    claims = jwt.verify(token, env.serviceJwt.publicKey, {
      algorithms: ['RS256'],
    }) as ServiceTokenClaims;
  } catch {
    return reject('verify_failed');
  }

  // 3. Require the `type:'service'` marker — this is what rejects a user token.
  if (claims.type !== 'service') {
    return reject('not_service_token');
  }

  // 4. Scope: captured for audit. The required-scope VALUE is owned by Identity and not yet
  // confirmed against its contract (internal spec §8 open-question #2), so it is not hard-gated
  // here — enforcing an unconfirmed value would reject legitimate callers. Network isolation +
  // the `type:'service'` check are the controls in place; scope-gating lands once Identity's
  // service-token contract is pinned.
  const scopes =
    typeof claims.scope === 'string' ? claims.scope.split(' ').filter((s) => s.length > 0) : [];

  // 5. Attach the verified caller for logging/audit — NEVER an end-user identity.
  req.serviceCaller = {clientId: claims.client_id ?? 'unknown', scopes};
  next();
}
