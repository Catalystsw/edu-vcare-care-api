import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {container} from '../../src/lib/di/container';
import {registerHelp} from '../../src/app/help/register';
import {helpRoutes} from '../../src/app/help/routes';
import {correlationId} from '../../src/lib/correlation/correlationId';
import {errorHandler} from '../../src/lib/error/errorHandler';
import {connectRedis} from '../../src/lib/redis/redis';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

// Real HTTP against the real service/repository/Postgres/Redis wiring (CLAUDE.md §12 — no
// mocks). Deferred-wiring: this suite builds its own app that registers the help module and
// mounts helpRoutes (src/routes.ts is owned by the parent wiring, mounted at /help-articles).
function makeApp() {
  registerHelp(container);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);
  app.use('/help-articles', helpRoutes);
  app.use(errorHandler);
  return app;
}

const adminCookie = () => testAuthCookie(signTestToken({userId: 1, role: 'admin', status: 'active'}));
const patientCookie = () =>
  testAuthCookie(signTestToken({userId: 42, role: 'patient', status: 'active'}));

async function createArticle(
  app: express.Express,
  body: Record<string, unknown>,
): Promise<{status: number; body: any}> {
  const res = await request(app)
    .post('/help-articles')
    .set('Cookie', adminCookie())
    .set('Idempotency-Key', `k-${Math.random()}`)
    .send(body);
  return {status: res.status, body: res.body};
}

const draft = {title: 'Draft only', body: 'hidden', category: 'appointments', audience: 'patient'};
const published = {
  title: 'Booking a visit',
  body: 'How to book',
  category: 'appointments',
  audience: 'patient',
  isPublished: true,
};

describe('help-articles (integration)', () => {
  const app = makeApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  describe('public list — published-only (rules 1, 3, 5)', () => {
    it('lists only published/live rows and hides drafts', async () => {
      await createArticle(app, published);
      await createArticle(app, draft); // isPublished omitted → draft

      const res = await request(app).get('/help-articles');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({title: 'Booking a visit', isPublished: true});
      expect(typeof res.body.data[0].id).toBe('string'); // public_id UUID, not numeric
      expect(res.body.meta).toMatchObject({hasMore: false, count: 1});
    });

    it('applies audience + category equality filters', async () => {
      await createArticle(app, {...published, audience: 'patient', category: 'appointments'});
      await createArticle(app, {...published, audience: 'doctor', category: 'billing'});

      const res = await request(app).get('/help-articles?audience=doctor&category=billing');
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({audience: 'doctor', category: 'billing'});
    });

    it('rejects a sortBy outside the allow-list with 400 (rule 6)', async () => {
      const res = await request(app).get('/help-articles?sortBy=body');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ValidationError');
    });
  });

  describe('public detail — published-only (rules 1, 7)', () => {
    it('returns a published article by public_id', async () => {
      const created = await createArticle(app, published);
      const id = created.body.data.id;
      const res = await request(app).get(`/help-articles/${id}`);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({id, title: 'Booking a visit'});
    });

    it('404s on a draft (no existence leak) and on an unknown UUID', async () => {
      const created = await createArticle(app, draft);
      const draftId = created.body.data.id;
      const draftRes = await request(app).get(`/help-articles/${draftId}`);
      expect(draftRes.status).toBe(404);
      expect(draftRes.body.error.code).toBe('HelpArticleNotFound');

      const unknown = await request(app).get('/help-articles/11111111-1111-4111-8111-111111111111');
      expect(unknown.status).toBe(404);
    });

    it('400s on a syntactically invalid UUID', async () => {
      const res = await request(app).get('/help-articles/not-a-uuid');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ValidationError');
    });
  });

  describe('admin writes (rules 2, 4, 8)', () => {
    it('rejects an unauthenticated write with 401 and a non-admin with 403', async () => {
      const anon = await request(app).post('/help-articles').send(published);
      expect(anon.status).toBe(401);

      const patient = await request(app)
        .post('/help-articles')
        .set('Cookie', patientCookie())
        .set('Idempotency-Key', 'k-patient')
        .send(published);
      expect(patient.status).toBe(403);
    });

    it('create draft → invisible → PATCH publish → appears in the public list', async () => {
      const created = await createArticle(app, draft);
      expect(created.status).toBe(201);
      expect(created.body.data.isPublished).toBe(false);
      const id = created.body.data.id;

      let list = await request(app).get('/help-articles');
      expect(list.body.data).toHaveLength(0);

      const patched = await request(app)
        .patch(`/help-articles/${id}`)
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-publish')
        .send({isPublished: true});
      expect(patched.status).toBe(200);
      expect(patched.body.data.isPublished).toBe(true);

      list = await request(app).get('/help-articles');
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].id).toBe(id);
    });

    it('soft-delete → gone from list + 404 detail; re-delete → 404', async () => {
      const created = await createArticle(app, published);
      const id = created.body.data.id;

      const del = await request(app)
        .delete(`/help-articles/${id}`)
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-del-1');
      expect(del.status).toBe(204);

      const list = await request(app).get('/help-articles');
      expect(list.body.data).toHaveLength(0);

      const detail = await request(app).get(`/help-articles/${id}`);
      expect(detail.status).toBe(404);

      const reDelete = await request(app)
        .delete(`/help-articles/${id}`)
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-del-2');
      expect(reDelete.status).toBe(404);
      expect(reDelete.body.error.code).toBe('HelpArticleNotFound');
    });
  });
});
