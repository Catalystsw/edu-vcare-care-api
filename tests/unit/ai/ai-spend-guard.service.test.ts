import {
  AiDailyTokenBudgetExceededError,
  AiGlobalTokenBudgetExceededError,
  AiSpendGuardUnavailableError,
} from '../../../src/app/ai/errors';
import {env} from '../../../src/lib/config/env';
import {utcDateKey} from '../../../src/pkg/utils/time';

// Unit: isolate the spend guard. Redis is the ONLY collaborator and it is mocked here — the one
// place mocks may live (CLAUDE.md §12). Covers ADR 0012 in full: reserve-worst-case before any
// provider call, the boundary request rejected AT reserve, fail-CLOSED (and PROMPTLY) on Redis
// trouble, best-effort reconcile, and the content/catalog caches.
jest.mock('../../../src/lib/redis/redis', () => ({
  redis: {
    multi: jest.fn(),
    pipeline: jest.fn(),
    get: jest.fn(),
    set: jest.fn(),
  },
}));

import {redis} from '../../../src/lib/redis/redis';
import {AiSpendGuardService} from '../../../src/app/ai/service/ai-spend-guard.service';
import {COMPLAINT_PARSE_PROMPT_VERSION} from '../../../src/app/ai/prompt/complaint-parse.prompt';
import type {ComplaintParseOutput} from '../../../src/app/ai/types';
import {AiUrgency} from '../../../src/app/ai/enums';

const multi = redis.multi as unknown as jest.Mock;
const pipeline = redis.pipeline as unknown as jest.Mock;
const redisGet = redis.get as unknown as jest.Mock;
const redisSet = redis.set as unknown as jest.Mock;

const USER_ID = 42;
const DAY = utcDateKey();
const GLOBAL_KEY = `ai:tok:global:${DAY}`;
const USER_KEY = `ai:tok:user:${USER_ID}:${DAY}`;
const TTL_48H = 172_800;

interface MultiChain {
  incrby: jest.Mock;
  expire: jest.Mock;
  exec: jest.Mock;
}

interface PipelineChain {
  incrby: jest.Mock;
  decrby: jest.Mock;
  exec: jest.Mock;
}

// A MULTI whose EXEC returns ioredis' [[err, value], …] shape.
function multiChain(globalTotal: number, userTotal: number): MultiChain {
  const chain: MultiChain = {
    incrby: jest.fn(),
    expire: jest.fn(),
    exec: jest.fn().mockResolvedValue([
      [null, globalTotal],
      [null, 1],
      [null, userTotal],
      [null, 1],
    ]),
  };
  chain.incrby.mockReturnValue(chain);
  chain.expire.mockReturnValue(chain);
  return chain;
}

function pipelineChain(): PipelineChain {
  const chain: PipelineChain = {
    incrby: jest.fn(),
    decrby: jest.fn(),
    exec: jest.fn().mockResolvedValue([]),
  };
  chain.incrby.mockReturnValue(chain);
  chain.decrby.mockReturnValue(chain);
  return chain;
}

function makeLogger() {
  return {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), log: jest.fn()};
}

const output = (overrides: Partial<ComplaintParseOutput> = {}): ComplaintParseOutput => ({
  symptoms: ['cough'],
  durationDays: 3,
  suggestedSpecialtySlug: 'cardiology',
  urgency: AiUrgency.Routine,
  redFlag: false,
  slugRejected: false,
  backstopMatched: false,
  cached: false,
  ...overrides,
});

let logger: ReturnType<typeof makeLogger>;
let guard: AiSpendGuardService;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
  logger = makeLogger();
  guard = new AiSpendGuardService(logger as never);
  pipeline.mockReturnValue(pipelineChain());
  redisSet.mockResolvedValue('OK');
  redisGet.mockResolvedValue(null);
});

describe('AiSpendGuardService.reserve — worst case charged BEFORE the provider call (rule 6)', () => {
  it('should INCRBY both counters in one MULTI and arm the 48h TTL with NX', async () => {
    const chain = multiChain(1_000, 500);
    multi.mockReturnValue(chain);

    const reservation = await guard.reserve(USER_ID, 1_000);

    expect(reservation).toEqual({globalKey: GLOBAL_KEY, userKey: USER_KEY, reserved: 1_000});
    expect(chain.incrby).toHaveBeenNthCalledWith(1, GLOBAL_KEY, 1_000);
    expect(chain.expire).toHaveBeenNthCalledWith(1, GLOBAL_KEY, TTL_48H, 'NX');
    expect(chain.incrby).toHaveBeenNthCalledWith(2, USER_KEY, 1_000);
    expect(chain.expire).toHaveBeenNthCalledWith(2, USER_KEY, TTL_48H, 'NX');
    expect(chain.exec).toHaveBeenCalledTimes(1);
    // Nothing released on a successful reserve.
    expect(pipeline).not.toHaveBeenCalled();
  });

  it('should use the UTC date in both keys, so reserve and reconcile share one day counter', async () => {
    multi.mockReturnValue(multiChain(10, 10));
    const reservation = await guard.reserve(7, 10);
    expect(reservation.globalKey).toBe(`ai:tok:global:${utcDateKey()}`);
    expect(reservation.userKey).toBe(`ai:tok:user:7:${utcDateKey()}`);
  });

  it('should allow the request whose total lands EXACTLY on the budget', async () => {
    multi.mockReturnValue(multiChain(100, env.ai.userDailyTokenBudget));
    await expect(guard.reserve(USER_ID, 1_000)).resolves.toMatchObject({reserved: 1_000});
  });

  it('should reject the BOUNDARY request with 429 and release the reservation (user quota, case 14)', async () => {
    multi.mockReturnValue(multiChain(100, env.ai.userDailyTokenBudget + 1));
    const release = pipelineChain();
    pipeline.mockReturnValue(release);

    await expect(guard.reserve(USER_ID, 1_000)).rejects.toBe(AiDailyTokenBudgetExceededError);
    expect(AiDailyTokenBudgetExceededError.statusCode).toBe(429);
    // Released in full — a rejected caller is not also charged for the attempt.
    expect(release.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 1_000);
    expect(release.decrby).toHaveBeenCalledWith(USER_KEY, 1_000);
  });

  it('should reject with 503 and release when the GLOBAL cap is exceeded (case 15)', async () => {
    multi.mockReturnValue(multiChain(env.ai.globalDailyTokenBudget + 1, 10));
    const release = pipelineChain();
    pipeline.mockReturnValue(release);

    await expect(guard.reserve(USER_ID, 800)).rejects.toBe(AiGlobalTokenBudgetExceededError);
    expect(AiGlobalTokenBudgetExceededError.statusCode).toBe(503);
    expect(release.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 800);
    expect(release.decrby).toHaveBeenCalledWith(USER_KEY, 800);
  });

  it('should evaluate the GLOBAL cap first when both are exceeded (a platform cap is not the caller’s fault)', async () => {
    multi.mockReturnValue(
      multiChain(env.ai.globalDailyTokenBudget + 1, env.ai.userDailyTokenBudget + 1),
    );
    await expect(guard.reserve(USER_ID, 800)).rejects.toBe(AiGlobalTokenBudgetExceededError);
  });

  describe('FAIL CLOSED (rule 7) — an unmetered LLM endpoint is worse than an unavailable one', () => {
    it('should throw AiSpendGuardUnavailable (503) when Redis errors', async () => {
      const chain = multiChain(0, 0);
      chain.exec.mockRejectedValue(new Error('ECONNREFUSED'));
      multi.mockReturnValue(chain);

      await expect(guard.reserve(USER_ID, 1_000)).rejects.toBe(AiSpendGuardUnavailableError);
      expect(AiSpendGuardUnavailableError.statusCode).toBe(503);
      expect(logger.error).toHaveBeenCalledWith(
        'AI spend guard reserve failed (fail-closed)',
        expect.objectContaining({error: 'ECONNREFUSED'}),
      );
    });

    it('should fail closed when the MULTI is aborted (EXEC returns null)', async () => {
      const chain = multiChain(0, 0);
      chain.exec.mockResolvedValue(null);
      multi.mockReturnValue(chain);
      await expect(guard.reserve(USER_ID, 1_000)).rejects.toBe(AiSpendGuardUnavailableError);
    });

    it('should fail closed when any queued command inside the MULTI reports an error', async () => {
      const chain = multiChain(0, 0);
      chain.exec.mockResolvedValue([
        [null, 10],
        [new Error('WRONGTYPE'), null],
        [null, 10],
        [null, 1],
      ]);
      multi.mockReturnValue(chain);
      await expect(guard.reserve(USER_ID, 1_000)).rejects.toBe(AiSpendGuardUnavailableError);
    });

    it('should fail closed when a counter comes back non-numeric', async () => {
      const chain = multiChain(0, 0);
      chain.exec.mockResolvedValue([
        [null, 'not-a-number'],
        [null, 1],
        [null, 10],
        [null, 1],
      ]);
      multi.mockReturnValue(chain);
      await expect(guard.reserve(USER_ID, 1_000)).rejects.toBe(AiSpendGuardUnavailableError);
    });

    it('should fail closed PROMPTLY when Redis hangs — the 1s ceiling, not a 40s wait (as-built #6)', async () => {
      jest.useFakeTimers();
      const chain = multiChain(0, 0);
      // ioredis QUEUES commands and retries the connection: an unreachable Redis produces a promise
      // that simply never settles. Without pkg/utils/promise `withTimeout` this awaited >40s before
      // failing closed — "fail closed" that hangs for 40 seconds is not fail-closed.
      chain.exec.mockReturnValue(new Promise(() => undefined));
      multi.mockReturnValue(chain);

      const reserving = guard.reserve(USER_ID, 1_000);
      const assertion = expect(reserving).rejects.toBe(AiSpendGuardUnavailableError);
      // Still pending just before the ceiling…
      await jest.advanceTimersByTimeAsync(999);
      // …and rejected at it.
      await jest.advanceTimersByTimeAsync(1);
      await assertion;
    });
  });
});

describe('AiSpendGuardService.reconcile — always, best-effort, on usage.total_tokens', () => {
  const reservation = {globalKey: GLOBAL_KEY, userKey: USER_KEY, reserved: 1_000};

  it('should DECRBY both counters by (reserved - actual) when the call cost less than the worst case', async () => {
    const chain = pipelineChain();
    pipeline.mockReturnValue(chain);

    await guard.reconcile(reservation, 175);

    expect(chain.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 825);
    expect(chain.decrby).toHaveBeenCalledWith(USER_KEY, 825);
    expect(chain.incrby).not.toHaveBeenCalled();
  });

  it('should INCRBY both counters on an HONEST OVERSPEND (the provider billed more than the worst case)', async () => {
    const chain = pipelineChain();
    pipeline.mockReturnValue(chain);

    await guard.reconcile(reservation, 1_500);

    expect(chain.incrby).toHaveBeenCalledWith(GLOBAL_KEY, 500);
    expect(chain.incrby).toHaveBeenCalledWith(USER_KEY, 500);
    expect(chain.decrby).not.toHaveBeenCalled();
  });

  it('should refund the WHOLE reservation when the provider reported no usage at all', async () => {
    const chain = pipelineChain();
    pipeline.mockReturnValue(chain);
    await guard.reconcile(reservation, 0);
    expect(chain.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 1_000);
    expect(chain.decrby).toHaveBeenCalledWith(USER_KEY, 1_000);
  });

  it('should issue no Redis command at all when the reservation matched actual spend exactly', async () => {
    await guard.reconcile(reservation, 1_000);
    expect(pipeline).not.toHaveBeenCalled();
  });

  it('should clamp a negative or fractional actual rather than trusting it', async () => {
    const chain = pipelineChain();
    pipeline.mockReturnValue(chain);
    await guard.reconcile(reservation, -50);
    expect(chain.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 1_000);

    const chain2 = pipelineChain();
    pipeline.mockReturnValue(chain2);
    await guard.reconcile(reservation, 100.9);
    expect(chain2.decrby).toHaveBeenCalledWith(GLOBAL_KEY, 900);
  });

  it('should swallow a Redis failure — the request outcome is unchanged, a warn is logged (case 18)', async () => {
    const chain = pipelineChain();
    chain.exec.mockRejectedValue(new Error('redis down'));
    pipeline.mockReturnValue(chain);

    await expect(guard.reconcile(reservation, 200)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      'AI spend guard reconcile failed (best-effort)',
      expect.objectContaining({reserved: 1_000, actual: 200}),
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('should bound a hanging refund too, so a Redis outage cannot stall the response', async () => {
    jest.useFakeTimers();
    const chain = pipelineChain();
    chain.exec.mockReturnValue(new Promise(() => undefined));
    pipeline.mockReturnValue(chain);

    const reconciling = guard.reconcile(reservation, 200);
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(reconciling).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('AiSpendGuardService — the content-hash cache (rule 9, ai spec §7.5)', () => {
  const sha = 'b'.repeat(64);

  it('should return null on a miss', async () => {
    redisGet.mockResolvedValue(null);
    await expect(guard.readCachedOutput(sha)).resolves.toBeNull();
    expect(redisGet).toHaveBeenCalledWith(`ai:hash:${sha}`);
  });

  it('should return the stored entry on a hit', async () => {
    redisGet.mockResolvedValue(
      JSON.stringify({
        output: output(),
        model: 'gpt-5.4-mini-2026-03-17',
        promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
      }),
    );
    const entry = await guard.readCachedOutput(sha);
    expect(entry?.model).toBe('gpt-5.4-mini-2026-03-17');
    expect(entry?.output.symptoms).toEqual(['cough']);
  });

  it('should treat an entry from an OLDER prompt version as a miss (no stale structure)', async () => {
    redisGet.mockResolvedValue(
      JSON.stringify({output: output(), model: 'm', promptVersion: 'cp-0'}),
    );
    await expect(guard.readCachedOutput(sha)).resolves.toBeNull();
  });

  it('should treat a corrupt entry as a miss and warn', async () => {
    redisGet.mockResolvedValue('{not json');
    await expect(guard.readCachedOutput(sha)).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      'AI content cache read failed; treating as miss',
      expect.any(Object),
    );
  });

  it('should treat a structurally wrong entry as a miss', async () => {
    redisGet.mockResolvedValue(
      JSON.stringify({output: null, model: 123, promptVersion: COMPLAINT_PARSE_PROMPT_VERSION}),
    );
    await expect(guard.readCachedOutput(sha)).resolves.toBeNull();
  });

  it('should treat a Redis error as a miss — degrade, never fail', async () => {
    redisGet.mockRejectedValue(new Error('redis down'));
    await expect(guard.readCachedOutput(sha)).resolves.toBeNull();
  });

  it('should store only the output/model/promptVersion, with cached forced to FALSE and a 24h TTL', async () => {
    await guard.writeCachedOutput(sha, output({cached: true}), 'gpt-5.4-mini-2026-03-17');

    expect(redisSet).toHaveBeenCalledTimes(1);
    const [key, payload, mode, ttl] = redisSet.mock.calls[0] as [string, string, string, number];
    expect(key).toBe(`ai:hash:${sha}`);
    expect(mode).toBe('EX');
    expect(ttl).toBe(86_400);
    const entry = JSON.parse(payload) as Record<string, unknown>;
    expect(entry).toEqual({
      output: {...output(), cached: false},
      model: 'gpt-5.4-mini-2026-03-17',
      promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
    });
    // No user id, no inference id, no text of any kind.
    expect(payload).not.toContain('userId');
    expect(payload).not.toContain(String(USER_ID));
  });

  it('should never fail the caller when the cache write errors', async () => {
    redisSet.mockRejectedValue(new Error('redis down'));
    await expect(guard.writeCachedOutput(sha, output(), 'm')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('AI content cache write failed', expect.any(Object));
  });
});

describe('AiSpendGuardService — the prompt catalog cache (degrade, never fail)', () => {
  it('should return the cached lines on a hit', async () => {
    redisGet.mockResolvedValue(JSON.stringify(['cardiology — Cardiology']));
    await expect(guard.readCatalogLines()).resolves.toEqual(['cardiology — Cardiology']);
    expect(redisGet).toHaveBeenCalledWith('ai:catalog:slugs');
  });

  it.each([
    ['a miss', null],
    ['a non-array payload', '{"a":1}'],
    ['an array of non-strings', '[1,2,3]'],
    ['corrupt JSON', 'nope'],
  ])('should return null for %s so the caller re-reads the catalog', async (_label, raw) => {
    redisGet.mockResolvedValue(raw);
    await expect(guard.readCatalogLines()).resolves.toBeNull();
  });

  it('should write the rendered lines with the 300s TTL', async () => {
    await guard.writeCatalogLines(['cardiology — Cardiology']);
    expect(redisSet).toHaveBeenCalledWith(
      'ai:catalog:slugs',
      JSON.stringify(['cardiology — Cardiology']),
      'EX',
      300,
    );
  });

  it('should never fail the caller when the catalog cache errors', async () => {
    redisGet.mockRejectedValue(new Error('redis down'));
    await expect(guard.readCatalogLines()).resolves.toBeNull();
    redisSet.mockRejectedValue(new Error('redis down'));
    await expect(guard.writeCatalogLines(['a'])).resolves.toBeUndefined();
  });
});
