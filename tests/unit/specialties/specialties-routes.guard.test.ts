import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {specialtiesRoutes} from '../../../src/app/specialties/routes';
import {errorHandler} from '../../../src/lib/error/errorHandler';
import {signTestToken, testAuthCookie} from '../../helpers/auth-token';

// Unit: the REAL specialties router. Admin-only writes are denied BEFORE the controller/DB is
// ever touched (rule 4, deny-by-default) — `restrictTo('admin')` runs ahead of the idempotency
// middleware and the lazily-resolved controller, so no Redis/Postgres is needed. The public GET
// carries no guard (not exercised here — it would hit the DB).
function makeApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/specialties', specialtiesRoutes);
  app.use(errorHandler);
  return app;
}

const UUID = '11111111-1111-4111-8111-111111111111';

const writes: {method: 'post' | 'patch'; path: string}[] = [
  {method: 'post', path: '/specialties'},
  {method: 'patch', path: `/specialties/${UUID}`},
];

describe('specialties routes — admin-only write guard (rule 4)', () => {
  const app = makeApp();

  describe.each(writes)('$method $path', ({method, path}) => {
    it('rejects an anonymous caller with 401 before the controller', async () => {
      const res = await request(app)[method](path).send({name: 'Cardiology', slug: 'cardiology'});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('NotAuthenticated');
    });

    it('rejects an authenticated non-admin (patient) with 403 before the controller', async () => {
      const token = signTestToken({userId: 42, role: 'patient', status: 'active'});
      const res = await request(app)
        [method](path)
        .set('Cookie', testAuthCookie(token))
        .send({name: 'Cardiology', slug: 'cardiology'});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('Forbidden');
    });

    it('rejects an authenticated doctor (non-admin) with 403 too', async () => {
      const token = signTestToken({userId: 43, role: 'doctor', status: 'active'});
      const res = await request(app)
        [method](path)
        .set('Cookie', testAuthCookie(token))
        .send({name: 'Cardiology', slug: 'cardiology'});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('Forbidden');
    });
  });
});
