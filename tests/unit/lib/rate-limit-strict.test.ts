import type {NextFunction, Request, Response} from 'express';
import {AppError} from '../../../src/lib/error/AppError';
import {toMs} from '../../../src/pkg/utils/time';

// Unit: isolate the fail-CLOSED limiter (ai spec §7.1). Mocks the shared ioredis client and the
// logger (CLAUDE.md §12 — mocks live only here). The pair of postures is the point: an endpoint that
// SPENDS MONEY must not become unmetered when Redis blinks, while public search stays
// availability-first. The last test in this file asserts the existing fail-OPEN `rateLimit` is
// unchanged, so the two postures can never be silently merged.
jest.mock('../../../src/lib/redis/redis', () => ({
  redis: {incr: jest.fn(), pexpire: jest.fn(), pttl: jest.fn()},
}));
jest.mock('../../../src/lib/logger/logger', () => ({
  logger: {warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn()},
}));

import {rateLimitStrict} from '../../../src/lib/http/rate-limit-strict';
import {rateLimit} from '../../../src/lib/http/rate-limit';
import {redis} from '../../../src/lib/redis/redis';
import {logger} from '../../../src/lib/logger/logger';

const incr = redis.incr as unknown as jest.Mock;
const pexpire = redis.pexpire as unknown as jest.Mock;
const pttl = redis.pttl as unknown as jest.Mock;
const errorLog = logger.error as unknown as jest.Mock;
const warnLog = logger.warn as unknown as jest.Mock;

const WINDOW = toMs(1, 'm');

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    ip: '203.0.113.7',
    socket: {remoteAddress: '203.0.113.7'},
    ...overrides,
  } as unknown as Request;
}

interface RunResult {
  next: jest.Mock;
  headers: Record<string, string>;
}

async function run(
  mw: ReturnType<typeof rateLimitStrict>,
  req: Request = makeReq(),
): Promise<RunResult> {
  const next = jest.fn();
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  } as unknown as Response;
  await mw(req, res, next as unknown as NextFunction);
  return {next, headers};
}

const aiUserLimiter = () =>
  rateLimitStrict('ai-parse-user', {windowMs: WINDOW, max: 3, keyBy: 'user', keyPrefix: 'ai:rpm'});
const aiIpLimiter = () =>
  rateLimitStrict('ai-parse-ip', {windowMs: WINDOW, max: 3, keyBy: 'ip', keyPrefix: 'ai:rpm'});

beforeEach(() => {
  jest.clearAllMocks();
  pexpire.mockResolvedValue(1);
  pttl.mockResolvedValue(WINDOW);
});

describe('rateLimitStrict — admission control for a money-spending endpoint (ai spec §7.1)', () => {
  it('should allow a request under the ceiling', async () => {
    incr.mockResolvedValue(1);
    const {next} = await run(aiIpLimiter());
    expect(next).toHaveBeenCalledWith();
  });

  it('should use the caller-supplied keyPrefix, producing ai:rpm:user:<id> and ai:rpm:ip:<ip>', async () => {
    incr.mockResolvedValue(1);
    await run(aiUserLimiter(), makeReq({user: {userId: 42, role: 'patient'}} as Partial<Request>));
    expect(incr).toHaveBeenCalledWith('ai:rpm:user:42');

    await run(aiIpLimiter());
    expect(incr).toHaveBeenCalledWith('ai:rpm:ip:203.0.113.7');
  });

  it('should default to the ratelimit:<name> namespace for parity with the fail-open limiter', async () => {
    incr.mockResolvedValue(1);
    await run(rateLimitStrict('other', {windowMs: WINDOW, max: 3, keyBy: 'ip'}));
    expect(incr).toHaveBeenCalledWith('ratelimit:other:ip:203.0.113.7');
  });

  it('should arm the window TTL only on the first hit (fixed window, not sliding)', async () => {
    incr.mockResolvedValueOnce(1);
    await run(aiIpLimiter());
    expect(pexpire).toHaveBeenCalledWith('ai:rpm:ip:203.0.113.7', WINDOW);

    incr.mockResolvedValueOnce(2);
    await run(aiIpLimiter());
    expect(pexpire).toHaveBeenCalledTimes(1);
  });

  it('should reject the (max+1)th request with 429 TooManyRequests and a Retry-After from PTTL', async () => {
    incr.mockResolvedValue(4); // max = 3
    pttl.mockResolvedValue(12_400);

    const {next, headers} = await run(aiIpLimiter());

    const err = next.mock.calls[0][0] as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('TooManyRequests');
    expect(err.statusCode).toBe(429);
    expect(headers['Retry-After']).toBe('13'); // ceil(12.4s)
  });

  it('should fall back to the full window for Retry-After when PTTL fails, never escalating a 429 to a 503', async () => {
    incr.mockResolvedValue(4);
    pttl.mockRejectedValue(new Error('redis blip'));

    const {next, headers} = await run(aiIpLimiter());

    expect((next.mock.calls[0][0] as AppError).code).toBe('TooManyRequests');
    expect(headers['Retry-After']).toBe('60');
  });

  it('should FAIL CLOSED with 503 RateLimiterUnavailable when Redis errors (rule 7)', async () => {
    incr.mockRejectedValue(new Error('ECONNREFUSED'));

    const {next} = await run(aiIpLimiter());

    const err = next.mock.calls[0][0] as AppError;
    expect(err.code).toBe('RateLimiterUnavailable');
    expect(err.statusCode).toBe(503);
    expect(errorLog).toHaveBeenCalledWith(
      'strict rate-limit check failed (fail-closed)',
      expect.objectContaining({name: 'ai-parse-ip'}),
    );
    // Never a pass-through: the request does NOT continue unmetered.
    expect(next).not.toHaveBeenCalledWith();
  });

  it('should log no request content when it fails closed', async () => {
    incr.mockRejectedValue(new Error('ECONNREFUSED'));
    await run(aiUserLimiter(), makeReq({user: {userId: 42, role: 'patient'}} as Partial<Request>));
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).not.toContain('203.0.113.7');
    expect(logged).not.toContain('42');
  });

  it('should fall back to IP bucketing when keyBy=user but the request is unauthenticated', async () => {
    incr.mockResolvedValue(1);
    await run(aiUserLimiter());
    expect(incr).toHaveBeenCalledWith('ai:rpm:ip:203.0.113.7');
  });

  it('should bucket two different client IPs separately (what trust proxy makes meaningful)', async () => {
    incr.mockResolvedValue(1);
    await run(aiIpLimiter(), makeReq({ip: '198.51.100.10'} as Partial<Request>));
    await run(aiIpLimiter(), makeReq({ip: '198.51.100.11'} as Partial<Request>));
    expect(incr).toHaveBeenNthCalledWith(1, 'ai:rpm:ip:198.51.100.10');
    expect(incr).toHaveBeenNthCalledWith(2, 'ai:rpm:ip:198.51.100.11');
  });
});

describe('the existing fail-OPEN rateLimit is UNCHANGED (ai spec §7.1: a second posture, not a rewrite)', () => {
  it('should still allow the request when Redis errors, logging a warning', async () => {
    incr.mockRejectedValue(new Error('redis down'));
    const next = jest.fn();
    await rateLimit('doctor-search', {windowMs: WINDOW, max: 3, keyBy: 'ip'})(
      makeReq(),
      {} as Response,
      next as unknown as NextFunction,
    );
    expect(next).toHaveBeenCalledWith();
    expect(next).not.toHaveBeenCalledWith(expect.any(AppError));
    expect(warnLog).toHaveBeenCalled();
  });
});
