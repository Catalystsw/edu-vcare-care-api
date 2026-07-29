import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {authenticate} from '../../../src/lib/auth/authenticate';
import {restrictTo} from '../../../src/lib/auth/restrict-to';
import {errorHandler} from '../../../src/lib/error/errorHandler';
import {signTestToken, testAuthCookie} from '../../helpers/auth-token';

// Unit: every admin route is admin-only and denies BEFORE any read/write (spec §4 rule 1, §6).
// Mounts the REAL authenticate + restrictTo('admin') guards in front of a sentinel that must never
// run for a non-admin. No DB/Redis/container touched — the guard rejects first. Mirrors the
// audit-guard test; parametrised over the five admin routes.
const ROUTES: ReadonlyArray<{method: 'get' | 'patch'; path: string}> = [
  {method: 'get', path: '/applications'},
  {method: 'get', path: '/applications/doc-1'},
  {method: 'patch', path: '/applications/doc-1/approve'},
  {method: 'patch', path: '/applications/doc-1/reject'},
  {method: 'patch', path: '/doctors/doc-1/suspend'},
];

function makeGuardedApp() {
  const reached = jest.fn((_req: express.Request, res: express.Response) => res.status(200).json({ok: true}));
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  const guards = [authenticate, restrictTo('admin')] as const;
  app.get('/applications', ...guards, reached);
  app.get('/applications/:id', ...guards, reached);
  app.patch('/applications/:id/approve', ...guards, reached);
  app.patch('/applications/:id/reject', ...guards, reached);
  app.patch('/doctors/:id/suspend', ...guards, reached);
  app.use(errorHandler);
  return {app, reached};
}

describe('admin routes — deny-by-default auth guard (rule 1)', () => {
  it.each(ROUTES)('rejects anonymous %s $path with 401 before the handler', async ({method, path}) => {
    const {app, reached} = makeGuardedApp();
    const res = await request(app)[method](path);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NotAuthenticated');
    expect(reached).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('rejects an authenticated patient (non-admin) %s $path with 403', async ({method, path}) => {
    const {app, reached} = makeGuardedApp();
    const token = signTestToken({userId: 42, role: 'patient', status: 'active'});
    const res = await request(app)[method](path).set('Cookie', testAuthCookie(token));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('Forbidden');
    expect(reached).not.toHaveBeenCalled();
  });

  it.each(ROUTES)('lets an admin through %s $path', async ({method, path}) => {
    const {app, reached} = makeGuardedApp();
    const token = signTestToken({userId: 1, role: 'admin', status: 'active'});
    const res = await request(app)[method](path).set('Cookie', testAuthCookie(token));
    expect(res.status).toBe(200);
    expect(reached).toHaveBeenCalledTimes(1);
  });
});
