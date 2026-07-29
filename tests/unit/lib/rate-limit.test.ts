import type {NextFunction, Request, Response} from 'express';
import {rateLimit} from '../../../src/lib/http/rate-limit';
import {AppError} from '../../../src/lib/error/AppError';
import {toMs} from '../../../src/pkg/utils/time';

// Unit: isolate the Redis-backed fixed-window limiter. Mocks the shared ioredis client and the
// logger (CLAUDE.md §12 — mocks live only here). Verifies: allow under the ceiling, 429 over it,
// the window TTL is set once on the first hit, IP vs user bucketing, and fail-OPEN on a Redis error.
jest.mock('../../../src/lib/redis/redis', () => ({
  redis: {incr: jest.fn(), pexpire: jest.fn().mockResolvedValue(1)},
}));
jest.mock('../../../src/lib/logger/logger', () => ({
  logger: {warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn()},
}));

import {redis} from '../../../src/lib/redis/redis';
import {logger} from '../../../src/lib/logger/logger';

const incr = redis.incr as unknown as jest.Mock;
const pexpire = redis.pexpire as unknown as jest.Mock;
const warn = logger.warn as unknown as jest.Mock;

function makeReq(overrides: Partial<Request> = {}): Request {
  return {ip: '203.0.113.7', socket: {remoteAddress: '203.0.113.7'}, ...overrides} as unknown as Request;
}

function run(mw: ReturnType<typeof rateLimit>, req: Request) {
  const next = jest.fn() as unknown as NextFunction;
  const res = {} as Response;
  return mw(req, res, next).then(() => next as unknown as jest.Mock);
}

beforeEach(() => {
  jest.clearAllMocks();
  pexpire.mockResolvedValue(1);
});

it('allows a request under the limit and passes next() with no error', async () => {
  incr.mockResolvedValue(1);
  const next = await run(rateLimit('t', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'ip'}), makeReq());
  expect(next).toHaveBeenCalledWith();
  expect(next).not.toHaveBeenCalledWith(expect.any(AppError));
});

it('sets the window TTL only on the first hit (fixed window, not sliding)', async () => {
  incr.mockResolvedValueOnce(1);
  await run(rateLimit('t', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'ip'}), makeReq());
  expect(pexpire).toHaveBeenCalledWith('ratelimit:t:ip:203.0.113.7', toMs(1, 'm'));

  incr.mockResolvedValueOnce(2);
  await run(rateLimit('t', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'ip'}), makeReq());
  expect(pexpire).toHaveBeenCalledTimes(1); // not re-armed on the 2nd hit
});

it('rejects the (max+1)th request in the window with 429 TooManyRequests', async () => {
  incr.mockResolvedValue(6); // max = 5
  const next = await run(rateLimit('t', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'ip'}), makeReq());
  const err = (next as unknown as jest.Mock).mock.calls[0][0];
  expect(err).toBeInstanceOf(AppError);
  expect(err.code).toBe('TooManyRequests');
  expect(err.statusCode).toBe(429);
});

it('buckets an authed write by the verified user id (keyBy=user)', async () => {
  incr.mockResolvedValue(1);
  const req = makeReq({user: {userId: 42, role: 'doctor'}} as unknown as Partial<Request>);
  await run(rateLimit('w', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'user'}), req);
  expect(incr).toHaveBeenCalledWith('ratelimit:w:user:42');
});

it('falls back to IP bucketing when keyBy=user but no user is present', async () => {
  incr.mockResolvedValue(1);
  await run(rateLimit('w', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'user'}), makeReq());
  expect(incr).toHaveBeenCalledWith('ratelimit:w:ip:203.0.113.7');
});

it('FAILS OPEN on a Redis error — allows the request and logs (availability over enforcement)', async () => {
  incr.mockRejectedValue(new Error('redis down'));
  const next = await run(rateLimit('t', {windowMs: toMs(1, 'm'), max: 5, keyBy: 'ip'}), makeReq());
  expect(next).toHaveBeenCalledWith(); // allowed through, no error
  expect(next).not.toHaveBeenCalledWith(expect.any(AppError));
  expect(warn).toHaveBeenCalled();
});
