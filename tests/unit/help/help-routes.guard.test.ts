import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {helpRoutes} from '../../../src/app/help/routes';
import {errorHandler} from '../../../src/lib/error/errorHandler';
import {signTestToken, testAuthCookie} from '../../helpers/auth-token';

// Unit: the REAL help router. Admin-only writes are denied BEFORE the controller/DB is ever
// touched (spec §4.2, rule 2) — deny-by-default. `restrictTo('admin')` runs ahead of the
// idempotency middleware and the lazily-resolved controller, so no Redis/Postgres is needed.
// Public reads carry no guard (not exercised here — they would hit the DB).
function makeApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/help-articles', helpRoutes);
  app.use(errorHandler);
  return app;
}

const UUID = '11111111-1111-4111-8111-111111111111';

const writes: {method: 'post' | 'patch' | 'delete'; path: string}[] = [
  {method: 'post', path: '/help-articles'},
  {method: 'patch', path: `/help-articles/${UUID}`},
  {method: 'delete', path: `/help-articles/${UUID}`},
];

describe('help routes — admin-only write guard (rule 2)', () => {
  const app = makeApp();

  describe.each(writes)('$method $path', ({method, path}) => {
    it('rejects an anonymous caller with 401 before the controller', async () => {
      const res = await request(app)[method](path).send({title: 't'});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('NotAuthenticated');
    });

    it('rejects an authenticated non-admin (patient) with 403 before the controller', async () => {
      const token = signTestToken({userId: 42, role: 'patient', status: 'active'});
      const res = await request(app)
        [method](path)
        .set('Cookie', testAuthCookie(token))
        .send({title: 't'});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('Forbidden');
    });
  });
});
