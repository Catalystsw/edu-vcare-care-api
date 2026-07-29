import type {NextFunction, Request, Response} from 'express';
import jwt from 'jsonwebtoken';
import {requireServiceToken} from '../../../src/lib/service-auth/require-service-token';
import {InvalidServiceTokenError} from '../../../src/lib/service-auth/errors';
import {signTestServiceToken} from '../../helpers/service-token';

// Unit: isolate the `requireServiceToken` guard (internal spec §6, business rules 1 & 2). No app,
// no DB — a hand-built req/res/next. Signs with the throwaway SERVICE keypair from tests/setup.ts.
function run(headers: Record<string, string | undefined>): {next: jest.Mock; req: Request} {
  const req = {headers, correlationId: 'corr-test'} as unknown as Request;
  const res = {} as Response;
  const next = jest.fn() as unknown as NextFunction;
  requireServiceToken(req, res, next);
  return {next: next as unknown as jest.Mock, req};
}

// A token SIGNED WITH THE SERVICE KEY but shaped like a user token (role/status, no `type:'service'`).
// It passes signature verification, so it isolates the `type:'service'` marker gate (rule 1).
function signServiceKeyedUserToken(): string {
  const privateKey = process.env.TEST_SERVICE_JWT_PRIVATE_KEY as string;
  return jwt.sign({role: 'admin', status: 'active', user_id: 7}, privateKey, {
    algorithm: 'RS256',
    subject: '7',
    expiresIn: '5m',
  });
}

describe('requireServiceToken (unit)', () => {
  // Rule 1 — a user token is rejected with 401.
  it('rejects a token that verifies but lacks the type:service marker (a user token) → 401', () => {
    const {next, req} = run({authorization: `Bearer ${signServiceKeyedUserToken()}`});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
    expect(req.serviceCaller).toBeUndefined();
  });

  it('ignores the access_token cookie entirely (reads only the Authorization header) → 401', () => {
    // A user credential travels as a cookie; the guard never looks there, so no Authorization = 401.
    const req = {
      headers: {},
      cookies: {access_token: signServiceKeyedUserToken()},
      correlationId: 'corr-test',
    } as unknown as Request;
    const next = jest.fn();
    requireServiceToken(req, {} as Response, next as unknown as NextFunction);
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  // Rule 2 — missing / malformed / bad-signature / wrong-algorithm / expired → 401.
  it('rejects a missing Authorization header → 401', () => {
    const {next} = run({});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  it('rejects a non-Bearer scheme → 401', () => {
    const {next} = run({authorization: 'Basic Zm9vOmJhcg=='});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  it('rejects an empty bearer token → 401', () => {
    const {next} = run({authorization: 'Bearer   '});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  it('rejects a garbage / bad-signature token → 401', () => {
    const {next} = run({authorization: 'Bearer not-a-real-jwt'});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  it('rejects a wrong-algorithm (HS256) token — never accepts none/HS256 → 401', () => {
    const hs = jwt.sign({type: 'service', client_id: 'x'}, 'a-shared-secret', {algorithm: 'HS256'});
    const {next} = run({authorization: `Bearer ${hs}`});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  it('rejects an expired service token → 401', () => {
    const privateKey = process.env.TEST_SERVICE_JWT_PRIVATE_KEY as string;
    const expired = jwt.sign({type: 'service', client_id: 'x'}, privateKey, {
      algorithm: 'RS256',
      expiresIn: -10,
    });
    const {next} = run({authorization: `Bearer ${expired}`});
    expect(next).toHaveBeenCalledWith(InvalidServiceTokenError);
  });

  // Rule 3 — a valid service token passes the guard and attaches the caller.
  it('accepts a valid RS256 service token, calls next() with no error, and attaches serviceCaller', () => {
    const token = signTestServiceToken({clientId: 'identity-service', scope: 'care:doctors:read'});
    const {next, req} = run({authorization: `Bearer ${token}`});
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(); // no argument = success
    expect(req.serviceCaller).toEqual({
      clientId: 'identity-service',
      scopes: ['care:doctors:read'],
    });
  });
});
