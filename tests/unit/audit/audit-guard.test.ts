import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {authenticate} from '../../../src/lib/auth/authenticate';
import {restrictTo} from '../../../src/lib/auth/restrict-to';
import {errorHandler} from '../../../src/lib/error/errorHandler';
import {signTestToken, testAuthCookie} from '../../helpers/auth-token';

// Unit: GET /audit-logs is admin-only and denies BEFORE any DB read (spec §4.5, §6). Mounts the
// REAL authenticate + restrictTo('admin') guards in front of a sentinel handler that must never
// run for a non-admin. No DB/Redis touched — the guard rejects first.
function makeGuardedApp() {
  const reached = jest.fn((_req: express.Request, res: express.Response) => res.status(200).json({ok: true}));
  const app = express();
  app.use(cookieParser());
  app.get('/audit-logs', authenticate, restrictTo('admin'), reached);
  app.use(errorHandler);
  return {app, reached};
}

describe('GET /audit-logs auth guard', () => {
  it('rejects an anonymous request with 401 Unauthorized before reaching the handler', async () => {
    const {app, reached} = makeGuardedApp();
    const res = await request(app).get('/audit-logs');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NotAuthenticated');
    expect(reached).not.toHaveBeenCalled();
  });

  it('rejects an authenticated non-admin (patient) with 403 Forbidden before the handler', async () => {
    const {app, reached} = makeGuardedApp();
    const token = signTestToken({userId: 42, role: 'patient', status: 'active'});
    const res = await request(app).get('/audit-logs').set('Cookie', testAuthCookie(token));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('Forbidden');
    expect(reached).not.toHaveBeenCalled();
  });

  it('lets an admin through to the handler', async () => {
    const {app, reached} = makeGuardedApp();
    const token = signTestToken({userId: 1, role: 'admin', status: 'active'});
    const res = await request(app).get('/audit-logs').set('Cookie', testAuthCookie(token));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ok: true});
    expect(reached).toHaveBeenCalledTimes(1);
  });
});
