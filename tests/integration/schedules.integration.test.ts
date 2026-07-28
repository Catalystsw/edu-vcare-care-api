import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {registerDoctors} from '../../src/app/doctors/register';
import {doctorsRoutes} from '../../src/app/doctors/routes';
import {registerSchedules} from '../../src/app/schedules/register';
import {schedulesRoutes} from '../../src/app/schedules/routes';
import {container} from '../../src/lib/di/container';
import {correlationId} from '../../src/lib/correlation/correlationId';
import {errorHandler} from '../../src/lib/error/errorHandler';
import {connectRedis} from '../../src/lib/redis/redis';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

// Real HTTP against the real schedules wiring + real Postgres/Redis (CLAUDE.md §12 — no mocks).
// Mounts both module routers directly (schedules depends on the doctors ownership seam) so the
// suite is runnable ahead of the central reconciler. registerDoctors runs before registerSchedules
// because ScheduleService injects DoctorsService.
function buildApp() {
  registerDoctors(container);
  registerSchedules(container);
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);
  app.use('/api/doctors', doctorsRoutes);
  app.use('/api/doctors/me', schedulesRoutes);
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

describe('schedules self-service (integration)', () => {
  const app = buildApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  function cookieFor(userId: number): string {
    return testAuthCookie(signTestToken({userId, role: 'doctor', status: 'active'}));
  }

  // Create the owning doctor_profile so the /doctors/me/* ownership seam resolves.
  async function seedDoctor(userId: number, cookie: string): Promise<void> {
    const res = await request(app).post('/api/doctors/apply').set('Cookie', cookie).send(applyBody);
    expect(res.status).toBe(201);
  }

  describe('working-hours', () => {
    it('PUT replaces the week and GET reads it back (public_id ids, HH:MM)', async () => {
      const cookie = cookieFor(2001);
      await seedDoctor(2001, cookie);

      const put = await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({
          workingHours: [
            {weekday: 1, startTime: '09:00', endTime: '12:00'},
            {weekday: 1, startTime: '13:00', endTime: '17:00'},
          ],
        });
      expect(put.status).toBe(200);
      expect(put.body.data).toHaveLength(2);
      expect(put.body.data[0].id).toEqual(expect.any(String)); // public_id, not numeric
      expect(put.body.data[0]).toMatchObject({weekday: 1, startTime: '09:00', endTime: '12:00'});

      const get = await request(app).get('/api/doctors/me/working-hours').set('Cookie', cookie);
      expect(get.status).toBe(200);
      expect(get.body.data).toHaveLength(2);
    });

    it('PUT is a full replace — a second PUT wipes the previous set; empty clears the week', async () => {
      const cookie = cookieFor(2002);
      await seedDoctor(2002, cookie);

      await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({workingHours: [{weekday: 2, startTime: '08:00', endTime: '10:00'}]});

      const replaced = await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({workingHours: [{weekday: 3, startTime: '10:00', endTime: '11:00'}]});
      expect(replaced.body.data).toHaveLength(1);
      expect(replaced.body.data[0].weekday).toBe(3);

      const cleared = await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({workingHours: []});
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toHaveLength(0);
    });

    it('rejects endTime <= startTime with 400 InvalidWorkingHours', async () => {
      const cookie = cookieFor(2003);
      await seedDoctor(2003, cookie);
      const res = await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({workingHours: [{weekday: 1, startTime: '17:00', endTime: '09:00'}]});
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('InvalidWorkingHours');
    });

    it('rejects overlapping blocks on the same weekday with 400 InvalidWorkingHours', async () => {
      const cookie = cookieFor(2004);
      await seedDoctor(2004, cookie);
      const res = await request(app)
        .put('/api/doctors/me/working-hours')
        .set('Cookie', cookie)
        .send({
          workingHours: [
            {weekday: 1, startTime: '09:00', endTime: '12:00'},
            {weekday: 1, startTime: '11:00', endTime: '15:00'},
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('InvalidWorkingHours');
    });

    it('a caller with no profile gets 404 DoctorProfileNotFound', async () => {
      const cookie = cookieFor(2005); // no seedDoctor
      const res = await request(app).get('/api/doctors/me/working-hours').set('Cookie', cookie);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('DoctorProfileNotFound');
    });
  });

  describe('exceptions', () => {
    it('POST custom_hours + day_off, GET (paginated), DELETE by public_id', async () => {
      const cookie = cookieFor(2010);
      await seedDoctor(2010, cookie);

      const custom = await request(app)
        .post('/api/doctors/me/exceptions')
        .set('Cookie', cookie)
        .send({date: '2026-08-10', type: 'custom_hours', startTime: '10:00', endTime: '14:00'});
      expect(custom.status).toBe(201);
      expect(custom.body.data.id).toEqual(expect.any(String));
      expect(custom.body.data).toMatchObject({type: 'custom_hours', startTime: '10:00', endTime: '14:00'});

      const dayOff = await request(app)
        .post('/api/doctors/me/exceptions')
        .set('Cookie', cookie)
        .send({date: '2026-08-11', type: 'day_off', reason: 'Holiday'});
      expect(dayOff.status).toBe(201);
      expect(dayOff.body.data).toMatchObject({type: 'day_off', startTime: null, endTime: null});

      const list = await request(app).get('/api/doctors/me/exceptions').set('Cookie', cookie);
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(2);
      expect(list.body.meta).toMatchObject({hasMore: false, count: 2});

      const del = await request(app)
        .delete(`/api/doctors/me/exceptions/${custom.body.data.id}`)
        .set('Cookie', cookie);
      expect(del.status).toBe(204);

      const after = await request(app).get('/api/doctors/me/exceptions').set('Cookie', cookie);
      expect(after.body.data).toHaveLength(1);
    });

    it('rejects a custom_hours without times with 400 InvalidScheduleException', async () => {
      const cookie = cookieFor(2011);
      await seedDoctor(2011, cookie);
      const res = await request(app)
        .post('/api/doctors/me/exceptions')
        .set('Cookie', cookie)
        .send({date: '2026-08-10', type: 'custom_hours'});
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('InvalidScheduleException');
    });

    it('DELETE of another doctor\'s exception returns 404 (ownership, never 403)', async () => {
      const ownerCookie = cookieFor(2012);
      await seedDoctor(2012, ownerCookie);
      const created = await request(app)
        .post('/api/doctors/me/exceptions')
        .set('Cookie', ownerCookie)
        .send({date: '2026-08-12', type: 'day_off'});

      const otherCookie = cookieFor(2013);
      await seedDoctor(2013, otherCookie);
      const res = await request(app)
        .delete(`/api/doctors/me/exceptions/${created.body.data.id}`)
        .set('Cookie', otherCookie);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ScheduleExceptionNotFound');
    });
  });

  describe('consultation-types', () => {
    it('POST, GET list, PATCH partial update', async () => {
      const cookie = cookieFor(2020);
      await seedDoctor(2020, cookie);

      const created = await request(app)
        .post('/api/doctors/me/consultation-types')
        .set('Cookie', cookie)
        .send({name: 'Follow-up', durationMinutes: 30, price: 5000});
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({name: 'Follow-up', durationMinutes: 30, price: 5000});
      const id = created.body.data.id;

      const list = await request(app).get('/api/doctors/me/consultation-types').set('Cookie', cookie);
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);

      const patched = await request(app)
        .patch(`/api/doctors/me/consultation-types/${id}`)
        .set('Cookie', cookie)
        .send({price: 7500});
      expect(patched.status).toBe(200);
      expect(patched.body.data).toMatchObject({name: 'Follow-up', price: 7500});
    });

    it('rejects durationMinutes < 1 with 400 (validation)', async () => {
      const cookie = cookieFor(2021);
      await seedDoctor(2021, cookie);
      const res = await request(app)
        .post('/api/doctors/me/consultation-types')
        .set('Cookie', cookie)
        .send({name: 'Zero', durationMinutes: 0, price: 100});
      expect(res.status).toBe(400);
    });

    it('PATCH of another doctor\'s type returns 404 ConsultationTypeNotFound', async () => {
      const ownerCookie = cookieFor(2022);
      await seedDoctor(2022, ownerCookie);
      const created = await request(app)
        .post('/api/doctors/me/consultation-types')
        .set('Cookie', ownerCookie)
        .send({name: 'Intake', durationMinutes: 45, price: 9000});

      const otherCookie = cookieFor(2023);
      await seedDoctor(2023, otherCookie);
      const res = await request(app)
        .patch(`/api/doctors/me/consultation-types/${created.body.data.id}`)
        .set('Cookie', otherCookie)
        .send({price: 1});
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ConsultationTypeNotFound');
    });
  });
});
