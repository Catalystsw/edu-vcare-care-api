// Unit: the retention job (case 30, ai spec §15). The repository, the knex pool and the logger are
// mocked (CLAUDE.md §12), so no DB is needed here — the SQL itself is exercised against real
// Postgres by the integration suite. What is asserted here is the CLI contract and the guard rails:
// `--days=0` can never empty the table, `--dry-run` has no path to a DELETE, a cron overlap is not a
// failure, and "0 rows to purge" is never a non-zero exit (otherwise the cron alerts every quiet day).
jest.mock('../../../src/app/ai/repository/ai-inference.repository', () => ({
  deleteAiInferencesOlderThan: jest.fn(),
  countAiInferencesOlderThan: jest.fn(),
}));
jest.mock('../../../src/lib/knex/knex', () => ({
  db: {raw: jest.fn(), destroy: jest.fn()},
}));
jest.mock('../../../src/lib/logger/logger', () => ({
  logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn()},
}));

import {
  countAiInferencesOlderThan,
  deleteAiInferencesOlderThan,
} from '../../../src/app/ai/repository/ai-inference.repository';
import {db} from '../../../src/lib/knex/knex';
import {logger} from '../../../src/lib/logger/logger';
import {env} from '../../../src/lib/config/env';

const deleteBatch = deleteAiInferencesOlderThan as jest.MockedFunction<
  typeof deleteAiInferencesOlderThan
>;
const countOlder = countAiInferencesOlderThan as jest.MockedFunction<
  typeof countAiInferencesOlderThan
>;
const dbRaw = (db as unknown as {raw: jest.Mock}).raw;
const dbDestroy = (db as unknown as {destroy: jest.Mock}).destroy;
const infoLog = logger.info as unknown as jest.Mock;
const errorLog = logger.error as unknown as jest.Mock;

const SCRIPT = '../../../scripts/purge-ai-inferences';
const originalArgv = process.argv;

// The advisory lock: `SELECT pg_try_advisory_lock(...) AS acquired`.
function lockAcquired(acquired: boolean): void {
  dbRaw.mockImplementation((sql: string) => {
    if (sql.includes('pg_try_advisory_lock')) return Promise.resolve({rows: [{acquired}]});
    return Promise.resolve({rows: []});
  });
}

// Run the script as the cron would: set argv, import it fresh, and capture the exit code.
async function runScript(args: string[]): Promise<number> {
  process.argv = ['node', 'scripts/purge-ai-inferences.ts', ...args];

  let settle: (code: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => {
    settle = resolve;
  });
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    settle(code ?? 0);
    return undefined as never;
  }) as never);

  jest.isolateModules(() => {
     
    require(SCRIPT);
  });

  const code = await exited;
  exitSpy.mockRestore();
  return code;
}

function summary(): Record<string, unknown> {
  const call = infoLog.mock.calls.find(([msg]) => msg === 'purge:ai summary') as
    | [string, Record<string, unknown>]
    | undefined;
  expect(call).toBeDefined();
  return (call as [string, Record<string, unknown>])[1];
}

beforeEach(() => {
  jest.clearAllMocks();
  lockAcquired(true);
  dbDestroy.mockResolvedValue(undefined);
  deleteBatch.mockResolvedValue({deleted: 0, inputTokens: 0, outputTokens: 0});
  countOlder.mockResolvedValue(0);
});

afterAll(() => {
  process.argv = originalArgv;
});

describe('purge:ai — argument validation (exit 2)', () => {
  it('should refuse --days=0 with exit 2 and touch no database at all', async () => {
    const code = await runScript(['--days=0']);

    expect(code).toBe(2);
    expect(deleteBatch).not.toHaveBeenCalled();
    expect(dbRaw).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(
      'purge:ai --days must be an integer >= 1 (0 would empty the table)',
      {days: 0},
    );
  });

  it.each([
    ['--days=-5', 2],
    ['--batch=0', 2],
    ['--batch=20000', 2],
    ['--max-batches=-1', 2],
    ['--unknown-flag', 2],
    ['--days=abc', 2],
  ])('should exit %s -> %i without deleting anything', async (arg, expected) => {
    const code = await runScript([arg]);
    expect(code).toBe(expected);
    expect(deleteBatch).not.toHaveBeenCalled();
  });
});

describe('purge:ai — the cutoff comes from --days (default = AI_RETENTION_DAYS)', () => {
  it('should use env.ai.retentionDays when --days is omitted', async () => {
    const code = await runScript([]);
    expect(code).toBe(0);
    expect(deleteBatch).toHaveBeenCalledWith(env.ai.retentionDays, 1000);
    expect(summary()).toMatchObject({days: env.ai.retentionDays, dryRun: false});
  });

  it('should pass an explicit --days and --batch through to the repository', async () => {
    await runScript(['--days=7', '--batch=500']);
    expect(deleteBatch).toHaveBeenCalledWith(7, 500);
  });

  it('should report a cutoff in the summary that matches the requested window', async () => {
    await runScript(['--days=30']);
    const cutoff = new Date(String(summary().cutoff)).getTime();
    const expected = Date.now() - 30 * 24 * 60 * 60 * 1000;
    expect(Math.abs(cutoff - expected)).toBeLessThan(60_000);
  });
});

describe('purge:ai — --dry-run has NO path to a DELETE', () => {
  it('should count only, log dryRun:true and exit 0', async () => {
    countOlder.mockResolvedValue(1_234);

    const code = await runScript(['--dry-run', '--days=30']);

    expect(code).toBe(0);
    expect(countOlder).toHaveBeenCalledWith(30);
    expect(deleteBatch).not.toHaveBeenCalled();
    expect(summary()).toMatchObject({dryRun: true, deletedTotal: 1_234, batches: 0, tokensPurged: 0});
  });
});

describe('purge:ai — batching and the reported counts', () => {
  it('should loop until a batch deletes 0 rows and report the totals', async () => {
    deleteBatch
      .mockResolvedValueOnce({deleted: 1_000, inputTokens: 10_000, outputTokens: 2_000})
      .mockResolvedValueOnce({deleted: 400, inputTokens: 4_000, outputTokens: 800})
      .mockResolvedValueOnce({deleted: 0, inputTokens: 0, outputTokens: 0});

    const code = await runScript(['--days=30']);

    expect(code).toBe(0);
    expect(deleteBatch).toHaveBeenCalledTimes(3);
    expect(summary()).toMatchObject({
      batches: 3,
      deletedTotal: 1_400,
      tokensPurged: 16_800,
    });
  });

  it('should stop at --max-batches (the safety brake for a first large run)', async () => {
    deleteBatch.mockResolvedValue({deleted: 1_000, inputTokens: 0, outputTokens: 0});

    const code = await runScript(['--max-batches=2']);

    expect(code).toBe(0);
    expect(deleteBatch).toHaveBeenCalledTimes(2);
    expect(summary()).toMatchObject({batches: 2, deletedTotal: 2_000});
  });

  it('should log a per-batch line only with --verbose', async () => {
    deleteBatch.mockResolvedValue({deleted: 0, inputTokens: 0, outputTokens: 0});

    await runScript(['--verbose']);
    expect(infoLog.mock.calls.some(([msg]) => msg === 'purge:ai batch')).toBe(true);

    jest.clearAllMocks();
    lockAcquired(true);
    deleteBatch.mockResolvedValue({deleted: 0, inputTokens: 0, outputTokens: 0});
    await runScript([]);
    expect(infoLog.mock.calls.some(([msg]) => msg === 'purge:ai batch')).toBe(false);
  });

  it('should exit 0 on a no-op run — "0 rows to purge" must never alert the cron', async () => {
    const code = await runScript([]);
    expect(code).toBe(0);
    expect(summary()).toMatchObject({deletedTotal: 0, batches: 1});
  });

  it('should be SAFE TO RE-RUN: an immediate second run deletes nothing and still exits 0', async () => {
    deleteBatch
      .mockResolvedValueOnce({deleted: 5, inputTokens: 50, outputTokens: 10})
      .mockResolvedValueOnce({deleted: 0, inputTokens: 0, outputTokens: 0});
    expect(await runScript(['--days=30'])).toBe(0);
    expect(summary()).toMatchObject({deletedTotal: 5});

    jest.clearAllMocks();
    lockAcquired(true);
    deleteBatch.mockResolvedValue({deleted: 0, inputTokens: 0, outputTokens: 0});

    expect(await runScript(['--days=30'])).toBe(0);
    expect(summary()).toMatchObject({deletedTotal: 0});
  });

  it('should omit estimatedCostUsd while the price envs are 0 ("estimation off")', async () => {
    deleteBatch
      .mockResolvedValueOnce({deleted: 10, inputTokens: 1_000, outputTokens: 100})
      .mockResolvedValueOnce({deleted: 0, inputTokens: 0, outputTokens: 0});

    await runScript([]);

    expect(env.openai.pricePer1mInput).toBe(0);
    expect(summary().estimatedCostUsd).toBeUndefined();
  });
});

describe('purge:ai — single runner and failure handling', () => {
  it('should exit 0 without deleting when the advisory lock is already held (a cron overlap is not a failure)', async () => {
    lockAcquired(false);

    const code = await runScript([]);

    expect(code).toBe(0);
    expect(deleteBatch).not.toHaveBeenCalled();
    expect(infoLog).toHaveBeenCalledWith('purge already running; exiting', expect.any(Object));
  });

  it('should release the lock and destroy the pool on the happy path', async () => {
    await runScript([]);
    expect(dbRaw.mock.calls.some(([sql]) => String(sql).includes('pg_advisory_unlock'))).toBe(true);
    expect(dbDestroy).toHaveBeenCalledTimes(1);
  });

  it('should exit 1 and still destroy the pool when the delete fails', async () => {
    deleteBatch.mockRejectedValue(new Error('SQL error'));

    const code = await runScript([]);

    expect(code).toBe(1);
    expect(errorLog).toHaveBeenCalledWith('purge:ai failed', expect.objectContaining({error: 'SQL error'}));
    expect(dbDestroy).toHaveBeenCalledTimes(1);
  });

  it('should exit 1 when the database is unreachable at lock time', async () => {
    dbRaw.mockRejectedValue(new Error('ECONNREFUSED'));
    const code = await runScript([]);
    expect(code).toBe(1);
    expect(dbDestroy).toHaveBeenCalledTimes(1);
  });
});
