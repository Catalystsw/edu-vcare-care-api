import type {NextFunction, Request, Response} from 'express';
import {AppError} from '../../../src/lib/error/AppError';
import {toMs} from '../../../src/pkg/utils/time';

// Unit: isolate the fail-CLOSED limiter (ai spec §7.1). Mocks the shared ioredis client and the
// logger (CLAUDE.md §12 — mocks live only here). The pair of postures is the point: an endpoint that
// SPENDS MONEY must not become unmetered when Redis blinks, while public search stays
// availability-first. The last test in this file asserts the existing fail-OPEN `rateLimit` is
// unchanged, so the two postures can never be silently merged.
jest.mock('../../../src/lib/redis/redis', () => ({
  redis: {incr: jest.fn(), pexpire: jest.fn(), pttl: jest.fn(), multi: jest.fn()},
}));
jest.mock('../../../src/lib/logger/logger', () => ({
  logger: {warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn()},
}));

import {rateLimitStrict} from '../../../src/lib/http/rate-limit-strict';
import {rateLimit} from '../../../src/lib/http/rate-limit';
import {redis} from '../../../src/lib/redis/redis';
import {logger} from '../../../src/lib/logger/logger';

const incr = redis.incr as unknown as jest.Mock;
const pttl = redis.pttl as unknown as jest.Mock;
const multi = redis.multi as unknown as jest.Mock;
const errorLog = logger.error as unknown as jest.Mock;
const warnLog = logger.warn as unknown as jest.Mock;

const WINDOW = toMs(1, 'm');
// The bound the middleware applies to every Redis call (rate-limit-strict.ts REDIS_OP_TIMEOUT_MS).
const REDIS_CEILING_MS = toMs(1, 's');

// The MULTI recorder. The middleware chains `.incr(key).pexpire(key, ms, 'NX').exec()`, so the mock
// records the chained commands and `exec` resolves with an ioredis-shaped [[err, value], …].
let chained: Array<[string, unknown[]]>;
const exec = jest.fn();

function makeMulti(): Record<string, unknown> {
  const builder = {
    incr(...args: unknown[]) {
      chained.push(['incr', args]);
      return builder;
    },
    pexpire(...args: unknown[]) {
      chained.push(['pexpire', args]);
      return builder;
    },
    exec: () => exec(),
  };
  return builder as unknown as Record<string, unknown>;
}

// What the chained MULTI actually sent, for the assertions below.
function sent(command: string): unknown[] | undefined {
  return chained.find(([name]) => name === command)?.[1];
}

// A successful MULTI: INCR returned `count`, PEXPIRE … NX armed (1) or was already armed (0).
function execOk(count: number, pexpireResult = 1): void {
  exec.mockResolvedValue([
    [null, count],
    [null, pexpireResult],
  ]);
}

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
  chained = [];
  multi.mockImplementation(() => makeMulti());
  execOk(1);
  pttl.mockResolvedValue(WINDOW);
});

describe('rateLimitStrict — admission control for a money-spending endpoint (ai spec §7.1)', () => {
  it('should allow a request under the ceiling', async () => {
    execOk(1);
    const {next} = await run(aiIpLimiter());
    expect(next).toHaveBeenCalledWith();
  });

  it('should use the caller-supplied keyPrefix, producing ai:rpm:user:<id> and ai:rpm:ip:<ip>', async () => {
    await run(aiUserLimiter(), makeReq({user: {userId: 42, role: 'patient'}} as Partial<Request>));
    expect(sent('incr')).toEqual(['ai:rpm:user:42']);

    chained = [];
    await run(aiIpLimiter());
    expect(sent('incr')).toEqual(['ai:rpm:ip:203.0.113.7']);
  });

  it('should default to the ratelimit:<name> namespace for parity with the fail-open limiter', async () => {
    await run(rateLimitStrict('other', {windowMs: WINDOW, max: 3, keyBy: 'ip'}));
    expect(sent('incr')).toEqual(['ratelimit:other:ip:203.0.113.7']);
  });

  it('should arm the window TTL in the SAME atomic MULTI as the INCR, with NX (fixed window, never sliding)', async () => {
    execOk(1);
    await run(aiIpLimiter());

    // One round trip, both commands, in order.
    expect(multi).toHaveBeenCalledTimes(1);
    expect(chained.map(([name]) => name)).toEqual(['incr', 'pexpire']);
    // NX ⇒ the TTL is set only when the key has none, so a request inside the window never
    // extends it — the fixed-window contract, now enforced by Redis rather than by a JS `if`.
    expect(sent('pexpire')).toEqual(['ai:rpm:ip:203.0.113.7', WINDOW, 'NX']);
  });

  it('should still send PEXPIRE NX on a LATER hit, so a key can never be left without a TTL', async () => {
    // The old `if (count === 1) pexpire(...)` skipped the TTL whenever the INCR succeeded and the
    // PEXPIRE then failed — leaving a key that only grows, 429-ing that caller forever. NX makes the
    // arming idempotent, so any orphaned key is repaired by the next request.
    execOk(7);
    await run(aiIpLimiter());
    expect(sent('pexpire')).toEqual(['ai:rpm:ip:203.0.113.7', WINDOW, 'NX']);
  });

  it('should reject the (max+1)th request with 429 TooManyRequests and a Retry-After from PTTL', async () => {
    execOk(4); // max = 3
    pttl.mockResolvedValue(12_400);

    const {next, headers} = await run(aiIpLimiter());

    const err = next.mock.calls[0][0] as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('TooManyRequests');
    expect(err.statusCode).toBe(429);
    expect(headers['Retry-After']).toBe('13'); // ceil(12.4s)
  });

  it('should fall back to the full window for Retry-After when PTTL fails, never escalating a 429 to a 503', async () => {
    execOk(4);
    pttl.mockRejectedValue(new Error('redis blip'));

    const {next, headers} = await run(aiIpLimiter());

    expect((next.mock.calls[0][0] as AppError).code).toBe('TooManyRequests');
    expect(headers['Retry-After']).toBe('60');
  });

  it('should FAIL CLOSED with 503 RateLimiterUnavailable when Redis errors (rule 7)', async () => {
    exec.mockRejectedValue(new Error('ECONNREFUSED'));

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

  it('should FAIL CLOSED when a command INSIDE the MULTI reports an error', async () => {
    // ioredis surfaces per-command failures in the result array, not as a rejection — an unchecked
    // `results[0][1]` would then be `null` and `count > max` would silently pass the request through.
    exec.mockResolvedValue([
      [new Error('WRONGTYPE'), null],
      [null, 1],
    ]);

    const {next} = await run(aiIpLimiter());

    expect((next.mock.calls[0][0] as AppError).code).toBe('RateLimiterUnavailable');
    expect(next).not.toHaveBeenCalledWith();
  });

  it('should FAIL CLOSED when the MULTI is aborted (exec ⇒ null)', async () => {
    exec.mockResolvedValue(null);
    const {next} = await run(aiIpLimiter());
    expect((next.mock.calls[0][0] as AppError).code).toBe('RateLimiterUnavailable');
  });

  it('should log no request content when it fails closed', async () => {
    exec.mockRejectedValue(new Error('ECONNREFUSED'));
    await run(aiUserLimiter(), makeReq({user: {userId: 42, role: 'patient'}} as Partial<Request>));
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).not.toContain('203.0.113.7');
    expect(logged).not.toContain('42');
  });

  it('should fall back to IP bucketing when keyBy=user but the request is unauthenticated', async () => {
    await run(aiUserLimiter());
    expect(sent('incr')).toEqual(['ai:rpm:ip:203.0.113.7']);
  });

  it('should bucket two different client IPs separately (what trust proxy makes meaningful)', async () => {
    await run(aiIpLimiter(), makeReq({ip: '198.51.100.10'} as Partial<Request>));
    const first = sent('incr');
    chained = [];
    await run(aiIpLimiter(), makeReq({ip: '198.51.100.11'} as Partial<Request>));

    expect(first).toEqual(['ai:rpm:ip:198.51.100.10']);
    expect(sent('incr')).toEqual(['ai:rpm:ip:198.51.100.11']);
  });
});

// The 40s-hang class of bug (as-built deviation #6), on the ONE Redis seam that had been left
// unbounded. `ioredis` queues commands against a connected-but-unresponsive server rather than
// failing fast, so a Redis that accepts the socket and never answers would park the request in the
// FIRST middleware — and every bounded fail-closed path behind it would never be reached.
describe('rateLimitStrict — a HANGING Redis is bounded, not merely a rejecting one', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should fail closed within the 1s ceiling when the MULTI never settles', async () => {
    exec.mockReturnValue(new Promise(() => undefined)); // never settles, never rejects

    const next = jest.fn();
    const res = {setHeader: jest.fn()} as unknown as Response;
    const done = aiIpLimiter()(makeReq(), res, next as unknown as NextFunction);

    // Still in flight just before the ceiling: the bound is a ceiling, not an eager rejection.
    await jest.advanceTimersByTimeAsync(REDIS_CEILING_MS - 1);
    expect(next).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    await done;

    const err = next.mock.calls[0][0] as AppError;
    expect(err.code).toBe('RateLimiterUnavailable');
    expect(err.statusCode).toBe(503);
    // The request is rejected, never passed through unmetered.
    expect(next).not.toHaveBeenCalledWith();
  });

  it('should not hang on a 429 either — a hanging PTTL falls back to the full window', async () => {
    execOk(4);
    pttl.mockReturnValue(new Promise(() => undefined));

    const next = jest.fn();
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    } as unknown as Response;
    const done = aiIpLimiter()(makeReq(), res, next as unknown as NextFunction);

    await jest.advanceTimersByTimeAsync(REDIS_CEILING_MS);
    await done;

    expect((next.mock.calls[0][0] as AppError).code).toBe('TooManyRequests');
    expect(headers['Retry-After']).toBe('60');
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
