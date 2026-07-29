import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {container} from '../../src/lib/di/container';
import {registerDoctors} from '../../src/app/doctors/register';
import {registerSpecialties} from '../../src/app/specialties/register';
import {registerInternal} from '../../src/app/internal/register';
import {doctorsRoutes} from '../../src/app/doctors/routes';
import {specialtiesRoutes} from '../../src/app/specialties/routes';
import {internalRoutes} from '../../src/app/internal/routes';
import {correlationId} from '../../src/lib/correlation/correlationId';
import {errorHandler} from '../../src/lib/error/errorHandler';
import {connectRedis} from '../../src/lib/redis/redis';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';
import {signTestServiceToken} from '../helpers/service-token';

// Real HTTP against the real internal wiring + real Postgres/Redis (CLAUDE.md §12 — no mocks; the
// email/system-external boundary is n/a here). Deferred-wiring: this suite builds its own app that
// registers doctors + specialties + internal and mounts internalRoutes at `/internal` OUTSIDE
// `/api` — mirroring how the central reconciler mounts it (src/routes.ts is owned by the parent
// wiring). A doctor is seeded through the real /api/doctors/apply path so the read is end-to-end.
function buildApp() {
  registerDoctors(container);
  registerSpecialties(container);
  registerInternal(container);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);
  app.use('/api/doctors', doctorsRoutes);
  app.use('/api/specialties', specialtiesRoutes);
  app.use('/internal', internalRoutes); // OUTSIDE /api — network-isolated
  app.use(errorHandler);
  return app;
}

const applyBody = {
  headline: 'Cardiologist',
  yearsExperience: 8,
  languages: ['en'],
  consultationFee: 5000,
  currency: 'usd',
  defaultSlotMinutes: 30,
  timezone: 'Europe/London',
};

async function seedDoctor(app: express.Express, userId: number): Promise<void> {
  const cookie = testAuthCookie(signTestToken({userId, role: 'patient', status: 'active'}));
  const res = await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
  expect(res.status).toBe(201);
}

describe('internal doctor-summary (integration)', () => {
  const app = buildApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  it('returns the non-clinical summary for a valid service token (200)', async () => {
    await seedDoctor(app, 7001);

    const res = await request(app)
      .get('/internal/doctors/7001/summary')
      .set('Authorization', `Bearer ${signTestServiceToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      userId: 7001,
      verificationStatus: 'pending',
      isAcceptingPatients: false,
      currency: 'USD',
      consultationFee: 5000,
    });
    expect(res.body.data.doctorId).toEqual(expect.any(String)); // public UUID
    expect(res.body.data).not.toHaveProperty('bio');
  });

  it('rejects a USER token (cookie) — service token only → 401 InvalidServiceToken', async () => {
    await seedDoctor(app, 7002);
    const userCookie = testAuthCookie(signTestToken({userId: 1, role: 'admin', status: 'active'}));

    const res = await request(app).get('/internal/doctors/7002/summary').set('Cookie', userCookie);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('InvalidServiceToken');
  });

  it('rejects a missing token → 401', async () => {
    const res = await request(app).get('/internal/doctors/7001/summary');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('InvalidServiceToken');
  });

  it('returns 404 DoctorProfileNotFound for a user with no doctor profile', async () => {
    const res = await request(app)
      .get('/internal/doctors/999999/summary')
      .set('Authorization', `Bearer ${signTestServiceToken()}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DoctorProfileNotFound');
  });
});
