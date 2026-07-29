import request from 'supertest';
import {createApp} from '../../src/app';
import {connectRedis} from '../../src/lib/redis/redis';
import {db} from '../../src/lib/knex/knex';
import {truncateAll} from '../helpers/db';
import {signTestToken, testAuthCookie} from '../helpers/auth-token';

// Real HTTP against the real app wiring + real Postgres/Redis (CLAUDE.md §12 — no mocks).
// Requires the datastores up + migrations applied (globalSetup migrates the test DB).
describe('GET /api/audit-logs (integration)', () => {
  const app = createApp();

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(async () => {
    await truncateAll();
  });

  it('lets an admin list audit logs after a seeded row (ids/context only)', async () => {
    await db('audit_logs').insert({
      actor_user_id: 55,
      action: 'record.read',
      entity_type: 'medical_record',
      entity_id: 800,
      metadata: JSON.stringify({consultationId: 42}),
    });

    const token = signTestToken({userId: 1, role: 'admin', status: 'active'});
    const res = await request(app).get('/api/audit-logs').set('Cookie', testAuthCookie(token));

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      actorUserId: 55,
      action: 'record.read',
      entityType: 'medical_record',
      entityId: 800,
      metadata: {consultationId: 42},
    });
    expect(typeof res.body.data[0].createdAt).toBe('string');
    // No clinical fields exist on the row, so none can leak.
    expect(res.body.data[0]).not.toHaveProperty('diagnosisText');
    expect(res.body.meta).toMatchObject({hasMore: false, count: 1});
  });

  it('filters by entityType + entityId (index-backed composite)', async () => {
    await db('audit_logs').insert([
      {actor_user_id: 55, action: 'record.read', entity_type: 'medical_record', entity_id: 800, metadata: '{}'},
      {actor_user_id: 55, action: 'doctor.approve', entity_type: 'doctor_profile', entity_id: 12, metadata: '{}'},
    ]);

    const token = signTestToken({userId: 1, role: 'admin', status: 'active'});
    const res = await request(app)
      .get('/api/audit-logs?entityType=doctor_profile&entityId=12')
      .set('Cookie', testAuthCookie(token));

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({action: 'doctor.approve', entityType: 'doctor_profile', entityId: 12});
  });

  it('rejects an authenticated non-admin with 403 Forbidden', async () => {
    const token = signTestToken({userId: 2, role: 'patient', status: 'active'});
    const res = await request(app).get('/api/audit-logs').set('Cookie', testAuthCookie(token));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('Forbidden');
  });

  it('rejects an anonymous request with 401', async () => {
    const res = await request(app).get('/api/audit-logs');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NotAuthenticated');
  });
});
