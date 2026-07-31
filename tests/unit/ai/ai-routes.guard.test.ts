import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {aiRoutes} from '../../../src/app/ai/routes';
import {errorHandler} from '../../../src/lib/error/errorHandler';
import {signTestToken, testAuthCookie} from '../../helpers/auth-token';

// Unit: the REAL ai router, exercising ONLY the guards that run before any datastore is touched
// (ai spec §3.1, §10.1). `authenticate` → `restrictTo('patient')` sit ahead of both rate limiters,
// the idempotency middleware and the lazily-resolved controller, so a 401/403 needs no Redis, no
// Postgres and no provider. Everything past the guards belongs to the integration suite.
function makeApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/ai', aiRoutes);
  app.use(errorHandler);
  return app;
}

const cookieFor = (role: string) =>
  testAuthCookie(signTestToken({userId: 42, role, status: 'active'}));

const endpoints: Array<{method: 'post' | 'get'; path: string}> = [
  {method: 'post', path: '/ai/complaint-parses'},
  {method: 'get', path: '/ai/inferences'},
];

describe('ai routes — patient-only, deny-by-default (rule 19)', () => {
  const app = makeApp();

  describe.each(endpoints)('$method $path', ({method, path}) => {
    it('should reject an anonymous caller with 401 before the controller', async () => {
      const res = await request(app)[method](path).send({text: 'chest tightness for two days'});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('NotAuthenticated');
    });

    it('should reject an invalid token with 401 InvalidToken', async () => {
      const res = await request(app)
        [method](path)
        .set('Cookie', 'access_token=not-a-jwt')
        .send({text: 'chest tightness for two days'});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('InvalidToken');
    });

    it.each(['doctor', 'admin'])(
      'should reject an authenticated %s with 403 Forbidden (health-adjacent data)',
      async (role) => {
        const res = await request(app)
          [method](path)
          .set('Cookie', cookieFor(role))
          .send({text: 'chest tightness for two days'});
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('Forbidden');
      },
    );
  });
});

describe('ai routes — registration (plain literal paths, no parameters)', () => {
  const app = makeApp();

  it('should not resolve GET /ai/complaint-parses (the write path is POST-only)', async () => {
    const res = await request(app).get('/ai/complaint-parses').set('Cookie', cookieFor('patient'));
    expect([404, 405]).toContain(res.status);
  });

  it('should not resolve POST /ai/inferences (the history path is GET-only)', async () => {
    const res = await request(app).post('/ai/inferences').set('Cookie', cookieFor('patient'));
    expect([404, 405]).toContain(res.status);
  });

  it('should NOT match a colon-style path — `/complaint-parses` is a literal, not a parameter', async () => {
    // The rejected AIP-136 form `/complaints:parse` would compile to a path PARAMETER under
    // path-to-regexp v8 and would therefore also match `/complaintsXparse`. Proof the chosen literal
    // has no such wildcard behaviour.
    for (const path of ['/ai/complaintsXparse', '/ai/complaints:parse', '/ai/complaint-parsesX']) {
      const res = await request(app).post(path).set('Cookie', cookieFor('patient'));
      expect(res.status).toBe(404);
    }
  });
});
