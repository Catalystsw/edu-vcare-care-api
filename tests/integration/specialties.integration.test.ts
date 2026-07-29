import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {container} from '../../src/lib/di/container';
import {registerSpecialties} from '../../src/app/specialties/register';
import {specialtiesRoutes} from '../../src/app/specialties/routes';
import {correlationId} from '../../src/lib/correlation/correlationId';
import {errorHandler} from '../../src/lib/error/errorHandler';
import {connectRedis} from '../../src/lib/redis/redis';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

// Real HTTP against the real service/repository/Postgres/Redis wiring (CLAUDE.md §12 — no
// mocks). Deferred-wiring: this suite builds its own app that registers the specialties module
// and mounts specialtiesRoutes (src/routes.ts is owned by the parent wiring, mounted at
// /specialties).
function makeApp() {
  registerSpecialties(container);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);
  app.use('/specialties', specialtiesRoutes);
  app.use(errorHandler);
  return app;
}

const adminCookie = () => testAuthCookie(signTestToken({userId: 1, role: 'admin', status: 'active'}));
const patientCookie = () =>
  testAuthCookie(signTestToken({userId: 42, role: 'patient', status: 'active'}));

async function createSpecialty(
  app: express.Express,
  body: Record<string, unknown>,
): Promise<{status: number; body: any}> {
  const res = await request(app)
    .post('/specialties')
    .set('Cookie', adminCookie())
    .set('Idempotency-Key', `k-${Math.random()}`)
    .send(body);
  return {status: res.status, body: res.body};
}

const cardiology = {name: 'Cardiology', slug: 'cardiology', description: 'Heart care'};
const dermatology = {name: 'Dermatology', slug: 'dermatology'};

describe('specialties (integration)', () => {
  const app = makeApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  describe('public list (rules 5, 6)', () => {
    it('lists the catalog unauthenticated, cursor-paginated, with public_id ids', async () => {
      await createSpecialty(app, cardiology);
      await createSpecialty(app, dermatology);

      const res = await request(app).get('/specialties');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(typeof res.body.data[0].id).toBe('string'); // public_id UUID, not numeric
      expect(res.body.data[0]).toHaveProperty('slug');
      expect(res.body.meta).toMatchObject({hasMore: false, count: 2});
    });

    it('sorts by the allow-listed `name` ascending', async () => {
      await createSpecialty(app, cardiology);
      await createSpecialty(app, dermatology);

      const res = await request(app).get('/specialties?sortBy=name&sortOrder=asc');
      expect(res.status).toBe(200);
      expect(res.body.data.map((s: any) => s.slug)).toEqual(['cardiology', 'dermatology']);
    });

    it('rejects a sortBy outside the allow-list with 400 (rule 6)', async () => {
      const res = await request(app).get('/specialties?sortBy=slug');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ValidationError');
    });
  });

  describe('admin create (rules 1, 4)', () => {
    it('creates a specialty (201) and returns it with a public_id', async () => {
      const created = await createSpecialty(app, cardiology);
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({name: 'Cardiology', slug: 'cardiology'});
      expect(typeof created.body.data.id).toBe('string');
    });

    it('rejects a duplicate slug with 409 SpecialtySlugTaken (rule 1)', async () => {
      await createSpecialty(app, cardiology);
      const dup = await createSpecialty(app, {...cardiology, name: 'Cardio'});
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('SpecialtySlugTaken');
    });

    it('rejects an unauthenticated create with 401 and a non-admin with 403 (rule 4)', async () => {
      const anon = await request(app).post('/specialties').send(cardiology);
      expect(anon.status).toBe(401);

      const patient = await request(app)
        .post('/specialties')
        .set('Cookie', patientCookie())
        .set('Idempotency-Key', 'k-patient')
        .send(cardiology);
      expect(patient.status).toBe(403);
    });
  });

  describe('admin patch (rules 2, 7, 8)', () => {
    it('updates name/description by public_id but leaves the slug immutable (rule 2)', async () => {
      const created = await createSpecialty(app, cardiology);
      const id = created.body.data.id;

      const patched = await request(app)
        .patch(`/specialties/${id}`)
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-patch')
        .send({name: 'Cardiology & Vascular', slug: 'hacked-slug'}); // slug stripped by whitelist
      expect(patched.status).toBe(200);
      expect(patched.body.data).toMatchObject({name: 'Cardiology & Vascular', slug: 'cardiology'});
    });

    it('404s on an unknown UUID and 400s on a syntactically invalid id (rule 7)', async () => {
      const unknown = await request(app)
        .patch('/specialties/11111111-1111-4111-8111-111111111111')
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-unknown')
        .send({name: 'X'});
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe('SpecialtyNotFound');

      const bad = await request(app)
        .patch('/specialties/not-a-uuid')
        .set('Cookie', adminCookie())
        .set('Idempotency-Key', 'k-bad')
        .send({name: 'X'});
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('ValidationError');
    });
  });
});
