import request from 'supertest';
import {createApp} from '../../src/app';
import {connectRedis} from '../../src/lib/redis/redis';

// Real HTTP against the real app wiring + real Postgres/Redis (CLAUDE.md §12).
// Requires the datastores to be up (docker-compose up postgres redis).
describe('GET /api/health (integration)', () => {
  const app = createApp();

  beforeAll(async () => {
    await connectRedis();
  });

  it('returns 200 { status: "ok" } when Postgres and Redis are reachable', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({status: 'ok'});
  });

  it('echoes the correlation id header', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('x-correlation-id', 'test-correlation-123');
    expect(res.headers['x-correlationid']).toBe('test-correlation-123');
  });
});
