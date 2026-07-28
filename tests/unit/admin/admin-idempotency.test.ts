import express from 'express';
import request from 'supertest';
import type {ICacheProvider} from '../../../src/pkg/cache/cache.interface';

// Unit: the non-strict idempotency middleware the admin PATCHes carry (spec §4 rule 12, §8 #3).
// A replay with the same Idempotency-Key returns the cached SUCCESSFUL response without re-running
// the handler; a first attempt that returned a 502 is NOT cached, so its retry re-executes
// (retriability of the approve/reject upstream failure). The container is mocked so a real Redis
// is never needed — a Map-backed fake cache stands in for the CacheProvider.

// In-memory fake cache shared with the mocked container.
const store = new Map<string, string>();
const fakeCache: ICacheProvider = {
  get: async (k) => store.get(k) ?? null,
  set: async (k, v) => {
    store.set(k, v);
  },
  del: async (k) => (store.delete(k) ? 1 : 0),
};

jest.mock('../../../src/lib/di/container', () => ({
  container: {resolve: () => fakeCache},
}));

// Imported AFTER the mock so idempotency() resolves the fake cache.
import {idempotency} from '../../../src/lib/idempotency/idempotency';

beforeEach(() => store.clear());

function appWith(handler: express.RequestHandler) {
  const app = express();
  app.use(express.json());
  app.patch('/applications/:id/approve', idempotency(), handler);
  return app;
}

const KEY = 'idem-key-abc';

describe('admin PATCH idempotency (rule 12)', () => {
  it('replays a cached 2xx response for the same Idempotency-Key without re-running the handler', async () => {
    const handler = jest.fn((_req: express.Request, res: express.Response) =>
      res.status(200).json({success: true, data: {n: handler.mock.calls.length}}),
    );
    const app = appWith(handler);

    const first = await request(app).patch('/applications/doc-1/approve').set('Idempotency-Key', KEY).send({});
    const replay = await request(app).patch('/applications/doc-1/approve').set('Idempotency-Key', KEY).send({});

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body); // identical cached response
    expect(handler).toHaveBeenCalledTimes(1); // handler ran once; the replay was served from cache
  });

  it('does NOT cache a 502, so a retry re-executes the handler (approve/reject retriability)', async () => {
    let calls = 0;
    const handler = jest.fn((_req: express.Request, res: express.Response) => {
      calls += 1;
      // First attempt fails upstream (502); the retry succeeds.
      if (calls === 1) return res.status(502).json({success: false, error: {code: 'UpstreamIdentityError'}});
      return res.status(200).json({success: true, data: {ok: true}});
    });
    const app = appWith(handler);

    const first = await request(app).patch('/applications/doc-1/approve').set('Idempotency-Key', KEY).send({});
    const retry = await request(app).patch('/applications/doc-1/approve').set('Idempotency-Key', KEY).send({});

    expect(first.status).toBe(502);
    expect(retry.status).toBe(200); // NOT replayed as the cached 502 — handler ran again
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
