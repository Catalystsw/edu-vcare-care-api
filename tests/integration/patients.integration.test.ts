import request from 'supertest';
import {createApp} from '../../src/app';
import {connectRedis} from '../../src/lib/redis/redis';
import {db} from '../../src/lib/knex/knex';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

/**
 * Real-wiring integration for the patients module (CLAUDE.md §12 — no mocks; real app + Postgres
 * + Redis). It is SKIPPED while the repo is mid-parallel-build: `/api/patients` is not mounted in
 * src/routes.ts and CONSULTATION_RELATIONSHIP_PORT is not yet bound (US4). The reconciler
 * un-skips this suite once it (a) calls `registerPatients(container)`, (b) mounts `patientsRoutes`
 * at `/patients`, and (c) binds the consultations relationship port. See the WIRING MANIFEST.
 *
 * The `patient_profiles` migration already runs in globalSetup, so the self-only cases below
 * (me / {id}) work with only the mount + registration; the doctor-relationship cases additionally
 * need the real `consultations` port (US4).
 */
describe.skip('patients (integration — activate after reconciler mounts /patients + US4 binds the port)', () => {
  const app = createApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  it('GET /api/patients/me → 404 before the first upsert (lazy create)', async () => {
    const token = signTestToken({userId: 100, role: 'patient', status: 'active'});
    const res = await request(app).get('/api/patients/me').set('Cookie', testAuthCookie(token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PatientProfileNotFound');
  });

  it('PATCH /api/patients/me creates lazily (200) then GET returns it', async () => {
    const token = signTestToken({userId: 100, role: 'patient', status: 'active'});
    const created = await request(app)
      .patch('/api/patients/me')
      .set('Cookie', testAuthCookie(token))
      .send({timezone: 'Africa/Cairo', gender: 'female', allergies: 'penicillin'});
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject({userId: 100, timezone: 'Africa/Cairo', gender: 'female'});
    expect(typeof created.body.data.id).toBe('string'); // public_id UUID

    const got = await request(app).get('/api/patients/me').set('Cookie', testAuthCookie(token));
    expect(got.status).toBe(200);
    expect(got.body.data.id).toBe(created.body.data.id);
  });

  it('PATCH /api/patients/me create branch without a timezone → 400 TimezoneRequired', async () => {
    const token = signTestToken({userId: 101, role: 'patient', status: 'active'});
    const res = await request(app)
      .patch('/api/patients/me')
      .set('Cookie', testAuthCookie(token))
      .send({gender: 'male'});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TimezoneRequired');
  });

  it('one profile per user — a concurrent double PATCH still yields a single row', async () => {
    const token = signTestToken({userId: 102, role: 'patient', status: 'active'});
    const body = {timezone: 'Europe/London'};
    const [a, b] = await Promise.all([
      request(app).patch('/api/patients/me').set('Cookie', testAuthCookie(token)).send(body),
      request(app).patch('/api/patients/me').set('Cookie', testAuthCookie(token)).send(body),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const rows = await db('patient_profiles').where('user_id', 102).whereNull('deleted_at');
    expect(rows).toHaveLength(1);
  });

  it('GET /api/patients/{id} cross-owner (another patient) → 404, not 403', async () => {
    const ownerToken = signTestToken({userId: 200, role: 'patient', status: 'active'});
    const created = await request(app)
      .patch('/api/patients/me')
      .set('Cookie', testAuthCookie(ownerToken))
      .send({timezone: 'Africa/Cairo'});
    const publicId = created.body.data.id;

    const otherToken = signTestToken({userId: 201, role: 'patient', status: 'active'});
    const res = await request(app)
      .get(`/api/patients/${publicId}`)
      .set('Cookie', testAuthCookie(otherToken));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PatientProfileNotFound');
  });
});
