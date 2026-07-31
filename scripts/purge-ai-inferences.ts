/**
 * `npm run purge:ai` — the `ai_inferences` retention job (docs/ai/spec.md §15).
 *
 *   npm run purge:ai -- [--days=<n>] [--batch=<n>] [--max-batches=<n>] [--dry-run] [--verbose]
 *
 * CRON/SCHEDULED-TASK DRIVEN (ECS Scheduled Task or k8s CronJob, daily 03:15 UTC) — deliberately
 * NOT an in-process timer: a `setInterval` in an autoscaled service runs once per task, dies with
 * the task, and is invisible to ops.
 *
 * A HARD delete, by design. `ai_inferences` has no `deleted_at` because a soft-delete would keep the
 * complaint fingerprint forever and defeat the whole retention window (ADR 0011).
 *
 * STANDALONE: uses lib/config/env, lib/knex and lib/logger only. It does NOT boot the DI container,
 * Express or Redis, so the cron path cannot be broken by app wiring.
 *
 * EXIT CODES: 0 success (including a dry run, a no-op run, and a lock-not-acquired run) · 1
 * unexpected failure (DB unreachable, SQL error) · 2 invalid arguments or config. "0 rows to purge"
 * is NEVER a non-zero exit — otherwise the cron alerts on every quiet day.
 */
// MUST be first: this standalone script pulls in `lib/logger`, which imports tsyringe's
// `@injectable`. tsyringe throws "requires a reflect polyfill" at import time without this —
// the server gets it from src/server.ts, but a script has no such entry point.
import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {estimateCostUsd} from '../src/app/ai/cost';
import {
  countAiInferencesOlderThan,
  deleteAiInferencesOlderThan,
} from '../src/app/ai/repository/ai-inference.repository';
import {env} from '../src/lib/config/env';
import {db} from '../src/lib/knex/knex';
import {logger} from '../src/lib/logger/logger';

const DEFAULT_BATCH = 1000;
const MAX_BATCH = 10_000;
// A short pause between batches to spare the DB — a purge is never the most important query running.
const BATCH_PAUSE_MS = 100;
// Advisory-lock name: two overlapping cron runs must not fight.
const LOCK_NAME = 'purge-ai-inferences';

const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_BAD_ARGS = 2;

type Options = {
  days: number;
  batch: number;
  maxBatches: number;
  dryRun: boolean;
  verbose: boolean;
};

function parseArgs(argv: string[]): Options | null {
  const opts: Options = {
    days: env.ai.retentionDays,
    batch: DEFAULT_BATCH,
    maxBatches: 0, // 0 = unlimited
    dryRun: false,
    verbose: false,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg === '--verbose') {
      opts.verbose = true;
      continue;
    }
    const match = /^--(days|batch|max-batches)=(-?\d+)$/.exec(arg);
    if (!match) {
      logger.error('purge:ai invalid argument', {arg});
      return null;
    }
    const value = Number(match[2]);
    if (!Number.isInteger(value)) return null;
    if (match[1] === 'days') opts.days = value;
    if (match[1] === 'batch') opts.batch = value;
    if (match[1] === 'max-batches') opts.maxBatches = value;
  }

  // `--days=0` would delete EVERYTHING, so it is rejected outright: this script must never be able
  // to empty the table, not even by typo.
  if (opts.days < 1) {
    logger.error('purge:ai --days must be an integer >= 1 (0 would empty the table)', {
      days: opts.days,
    });
    return null;
  }
  if (opts.batch < 1 || opts.batch > MAX_BATCH) {
    logger.error('purge:ai --batch must be between 1 and 10000', {batch: opts.batch});
    return null;
  }
  if (opts.maxBatches < 0) {
    logger.error('purge:ai --max-batches must be >= 0 (0 = unlimited)', {
      maxBatches: opts.maxBatches,
    });
    return null;
  }
  return opts;
}

// One runner at a time. A cron overlap is NOT a failure, so a lost race exits 0.
async function tryAcquireLock(): Promise<boolean> {
  const result = (await db.raw('SELECT pg_try_advisory_lock(hashtext(?)) AS acquired', [
    LOCK_NAME,
  ])) as {rows: Array<{acquired: boolean}>};
  return result.rows[0]?.acquired === true;
}

async function releaseLock(): Promise<void> {
  await db.raw('SELECT pg_advisory_unlock(hashtext(?))', [LOCK_NAME]);
}

async function main(): Promise<number> {
  const correlationId = `purge-ai-${randomUUID()}`;
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) return EXIT_BAD_ARGS;

  const startedAt = Date.now();
  let locked = false;

  try {
    locked = await tryAcquireLock();
    if (!locked) {
      logger.info('purge already running; exiting', {correlationId, days: opts.days});
      return EXIT_OK;
    }

    // The cutoff is computed in SQL (`NOW() - make_interval(days => :days)`) so the DB clock is
    // authoritative; this value is for the log summary only.
    const cutoff = new Date(Date.now() - opts.days * 24 * 60 * 60 * 1000).toISOString();

    if (opts.dryRun) {
      // A dry run COUNTS and issues no DELETE — there is no code path from here to a delete.
      const deletedTotal = await countAiInferencesOlderThan(opts.days);
      logger.info('purge:ai summary', {
        correlationId,
        days: opts.days,
        cutoff,
        batches: 0,
        deletedTotal,
        tokensPurged: 0,
        elapsedMs: Date.now() - startedAt,
        dryRun: true,
      });
      return EXIT_OK;
    }

    let batches = 0;
    let deletedTotal = 0;
    let inputTokens = 0;
    let outputTokens = 0;

    // Loop until a batch deletes 0 rows (or --max-batches is hit). Each batch is its own statement,
    // so a mid-run kill leaves a consistent PARTIAL purge and the predicate (absolute, not relative
    // to a starting offset) makes a re-run simply resume.
    for (;;) {
      const batchStartedAt = Date.now();
      const result = await deleteAiInferencesOlderThan(opts.days, opts.batch);
      batches += 1;
      deletedTotal += result.deleted;
      inputTokens += result.inputTokens;
      outputTokens += result.outputTokens;

      if (opts.verbose) {
        logger.info('purge:ai batch', {
          correlationId,
          batch: batches,
          deleted: result.deleted,
          elapsedMs: Date.now() - batchStartedAt,
        });
      }

      if (result.deleted === 0) break;
      if (opts.maxBatches > 0 && batches >= opts.maxBatches) break;
      await sleep(BATCH_PAUSE_MS);
    }

    // There is no PII or clinical data to leak here — the table holds none by construction.
    logger.info('purge:ai summary', {
      correlationId,
      days: opts.days,
      cutoff,
      batches,
      deletedTotal,
      tokensPurged: inputTokens + outputTokens,
      estimatedCostUsd: estimateCostUsd(
        inputTokens,
        outputTokens,
        env.openai.pricePer1mInput,
        env.openai.pricePer1mOutput,
      ),
      elapsedMs: Date.now() - startedAt,
      dryRun: false,
    });
    return EXIT_OK;
  } catch (err) {
    logger.error('purge:ai failed', {
      correlationId,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    return EXIT_FAILURE;
  } finally {
    // Release the lock before the pool closes; both failures are non-fatal to the exit code we
    // already decided.
    if (locked) {
      try {
        await releaseLock();
      } catch {
        // The lock is session-scoped, so closing the pool below releases it anyway.
      }
    }
    await db.destroy();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

void main().then((code) => {
  process.exit(code);
});
