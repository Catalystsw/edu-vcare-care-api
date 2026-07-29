import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {registerDoctors} from '../../src/app/doctors/register';
import {doctorsRoutes} from '../../src/app/doctors/routes';
import {container} from '../../src/lib/di/container';
import {correlationId} from '../../src/lib/correlation/correlationId';
import {errorHandler} from '../../src/lib/error/errorHandler';
import {connectRedis} from '../../src/lib/redis/redis';
import {db} from '../../src/lib/knex/knex';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

// Real HTTP against the real doctors wiring + real Postgres/Redis (CLAUDE.md §12 — no mocks).
// Mounts the module router directly so the suite is runnable ahead of the central reconciler
// wiring /api/doctors + registerDoctors into container.ts / routes.ts.
function buildApp() {
  registerDoctors(container);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);
  app.use('/api/doctors', doctorsRoutes);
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

describe('doctors onboarding (integration)', () => {
  const app = buildApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  function cookieFor(userId: number): string {
    return testAuthCookie(signTestToken({userId, role: 'patient', status: 'active'}));
  }

  it('applies, then reads the profile back (pending, not accepting, currency normalized)', async () => {
    const cookie = cookieFor(1001);

    const applyRes = await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    expect(applyRes.status).toBe(201);
    expect(applyRes.body.data).toMatchObject({
      userId: 1001,
      verificationStatus: 'pending',
      isAcceptingPatients: false,
      currency: 'USD',
    });
    expect(applyRes.body.data.id).toEqual(expect.any(String)); // public_id UUID, not numeric

    const meRes = await request(app).get('/api/doctors/me').set('Cookie', cookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.headline).toBe('Cardiologist');
  });

  it('rejects a second apply from the same user with 409 DoctorProfileExists', async () => {
    const cookie = cookieFor(1002);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    const second = await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DoctorProfileExists');
  });

  it('rejects an invalid IANA timezone with 400 InvalidTimezone', async () => {
    const res = await request(app)
      .post('/api/doctors/apply')
      .set('Cookie', cookieFor(1003))
      .send({...applyBody, timezone: 'Mars/Phobos'});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('InvalidTimezone');
  });

  it('returns 404 DoctorProfileNotFound on /me for a user without a profile', async () => {
    const res = await request(app).get('/api/doctors/me').set('Cookie', cookieFor(1004));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DoctorProfileNotFound');
  });

  it('toggles isAcceptingPatients via PATCH /me without changing verification_status', async () => {
    const cookie = cookieFor(1005);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);

    const patch = await request(app)
      .patch('/api/doctors/me')
      .set('Cookie', cookie)
      .send({isAcceptingPatients: true});
    expect(patch.status).toBe(200);
    expect(patch.body.data.isAcceptingPatients).toBe(true);
    expect(patch.body.data.verificationStatus).toBe('pending');
  });

  it('ignores a client-supplied verificationStatus on PATCH (immutable via self-service)', async () => {
    const cookie = cookieFor(1006);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);

    const patch = await request(app)
      .patch('/api/doctors/me')
      .set('Cookie', cookie)
      .send({headline: 'Updated', verificationStatus: 'verified'});
    expect(patch.status).toBe(200);
    expect(patch.body.data.headline).toBe('Updated');
    expect(patch.body.data.verificationStatus).toBe('pending'); // never promoted
  });

  it('mints an upload URL, records the key, and reads it back as a signed URL (never the raw key)', async () => {
    const cookie = cookieFor(1007);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);

    const uploadRes = await request(app)
      .post('/api/doctors/me/documents/upload-url')
      .set('Cookie', cookie)
      .send({fileType: 'application/pdf'});
    expect(uploadRes.status).toBe(200);
    const {uploadUrl, key} = uploadRes.body.data;
    expect(uploadUrl).toEqual(expect.any(String));
    expect(key).toContain('verification-documents/');

    const recordRes = await request(app)
      .post('/api/doctors/me/documents')
      .set('Cookie', cookie)
      .send({type: 'license', fileUrl: key});
    expect(recordRes.status).toBe(201);
    expect(recordRes.body.data).toMatchObject({type: 'license', status: 'pending'});
    expect(recordRes.body.data.signedUrl).toEqual(expect.any(String));
    expect(recordRes.body.data).not.toHaveProperty('fileUrl'); // raw key never exposed

    const appView = await request(app).get('/api/doctors/me/application').set('Cookie', cookie);
    expect(appView.status).toBe(200);
    expect(appView.body.data.documents).toHaveLength(1);
    expect(appView.body.data.documents[0].signedUrl).toEqual(expect.any(String));
    expect(appView.body.data.documents[0]).not.toHaveProperty('fileUrl');
  });

  it('rejects an upload-url for a disallowed MIME type with 400 InvalidFileType', async () => {
    const cookie = cookieFor(1008);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    const res = await request(app)
      .post('/api/doctors/me/documents/upload-url')
      .set('Cookie', cookie)
      .send({fileType: 'application/zip'});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('InvalidFileType');
  });

  it('rejects recording a key outside the caller namespace with 400 InvalidStorageKey', async () => {
    const cookie = cookieFor(1009);
    await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    const res = await request(app)
      .post('/api/doctors/me/documents')
      .set('Cookie', cookie)
      .send({type: 'license', fileUrl: 'verification-documents/someone-else/x.pdf'});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('InvalidStorageKey');
  });

  it('rejects an anonymous request with 401', async () => {
    const res = await request(app).get('/api/doctors/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NotAuthenticated');
  });

  afterAll(async () => {
    await db.destroy();
  });
});
