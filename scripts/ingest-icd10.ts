/**
 * `npm run ingest:icd10` — the one-time ICD-10-CM catalog + embedding load (docs/icd10/spec.md §15).
 *
 *   npm run ingest:icd10 -- [--year=<n>] [--limit=<n>] [--batch=<n>] [--dry-run]
 *
 * An OPERATOR job: run once at first deploy, then again when the CDC publishes a new fiscal year.
 * It bypasses the per-user spend guard (there is no user) but reports tokens and estimated cost.
 *
 * Phases: download → parse → upsert → embed → sweep stale rows → REINDEX the HNSW graph.
 *
 * RESUMABLE by design: `chunk_sha256` decides whether a row needs re-embedding, so a crash at 80%
 * costs the remaining 20% rather than the whole run, and a yearly refresh costs cents.
 *
 * Standalone — uses env/knex/logger and the embeddings seam only, never the DI container or Express.
 * EXIT: 0 ok (including dry runs) · 1 failure · 2 bad arguments.
 */
// MUST be first: pulls in modules using tsyringe's `@injectable`, which needs the polyfill.
import 'reflect-metadata';
import {buildIngestRows} from '../src/app/ai/icd10/ingest/build';
import {CACHE_DIR, ICD10_RELEASE_YEAR, ICD10_SOURCES, fetchArchive, readZipMember} from '../src/app/ai/icd10/ingest/download';
import type {Icd10IngestRow, Icd10PendingRow} from '../src/app/ai/icd10/types';
import {env} from '../src/lib/config/env';
import {EMBEDDING_BATCH_SIZE, EmbeddingsClient} from '../src/lib/llm-client/embeddings';
import {db} from '../src/lib/knex/knex';
import {Logger, logger} from '../src/lib/logger/logger';

// Rows per INSERT — well under Postgres's 65,535 bound-parameter ceiling at ~15 columns each.
const UPSERT_CHUNK = 1_000;

type Options = {year: number; limit: number; batch: number; dryRun: boolean};

function parseArgs(argv: string[]): Options | null {
  const opts: Options = {year: ICD10_RELEASE_YEAR, limit: 0, batch: EMBEDDING_BATCH_SIZE, dryRun: false};
  for (const arg of argv) {
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    const match = /^--(year|limit|batch)=(\d+)$/.exec(arg);
    if (!match) {
      process.stderr.write(`Unknown argument: ${arg}\n`);
      return null;
    }
    opts[match[1] as 'year' | 'limit' | 'batch'] = Number(match[2]);
  }
  if (opts.batch < 1 || opts.batch > EMBEDDING_BATCH_SIZE) {
    process.stderr.write(`--batch must be 1..${EMBEDDING_BATCH_SIZE}\n`);
    return null;
  }
  return opts;
}

async function main(): Promise<number> {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) return 2;

  // The kill switch does NOT gate ingestion — an operator must load the catalog BEFORE enabling
  // the endpoint. The key is still required, and checking here beats discovering it after a 19 MB
  // download and a multi-minute parse.
  if (!opts.dryRun && !env.openai.key) {
    process.stderr.write('OPENAI_KEY is required to embed. Use --dry-run to parse without it.\n');
    return 2;
  }

  const startedAt = Date.now();
  process.stdout.write(`[1/6] download  (cache: ${CACHE_DIR})\n`);
  const codesZip = await fetchArchive(ICD10_SOURCES.codes.url, `icd10cm-codes-${opts.year}.zip`);
  const tableZip = await fetchArchive(ICD10_SOURCES.tableAndIndex.url, `icd10cm-table-index-${opts.year}.zip`);

  process.stdout.write('[2/6] parse\n');
  const all = buildIngestRows(
    readZipMember(codesZip, ICD10_SOURCES.codes.orderMember),
    readZipMember(tableZip, ICD10_SOURCES.tableAndIndex.tabularMember),
    readZipMember(tableZip, ICD10_SOURCES.tableAndIndex.indexMember),
  );
  const rows = opts.limit > 0 ? all.slice(0, opts.limit) : all;
  process.stdout.write(
    `        ${rows.length} codes (${rows.filter((r) => r.isBillable).length} billable, ` +
      `${rows.filter((r) => r.inclusionTerms.length > 0).length} inclusion, ` +
      `${rows.filter((r) => r.indexTerms.length > 0).length} indexed)\n`,
  );

  if (opts.dryRun) {
    process.stdout.write(`\n--dry-run: no writes, no provider calls.\n\nSample chunk:\n${'-'.repeat(60)}\n${rows[0]?.chunkText ?? ''}\n`);
    return 0;
  }

  process.stdout.write('[3/6] upsert\n');
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    await upsertBatch(rows.slice(i, i + UPSERT_CHUNK), opts.year);
    process.stdout.write(`\r        ${Math.min(i + UPSERT_CHUNK, rows.length)}/${rows.length}`);
  }

  // Only rows with a NULL vector — everything already embedded under an unchanged chunk is skipped,
  // which is what makes a re-run nearly free.
  const pendingBefore = await countPending();
  process.stdout.write(`\n[4/6] embed     ${pendingBefore} pending, ${rows.length - pendingBefore} unchanged\n`);

  const embeddings = new EmbeddingsClient(new Logger());
  let embedded = 0;
  let tokens = 0;
  for (;;) {
    const pending = await nextPending(opts.batch);
    if (pending.length === 0) break;
    const outcome = await embedBatchWithRetry(embeddings, pending.map((r) => r.chunk_text));
    await writeVectors(pending, outcome.vectors);
    embedded += pending.length;
    tokens += outcome.usage.totalTokens;
    process.stdout.write(`\r        ${embedded}/${pendingBefore}  (${tokens} tokens)`);
  }

  // Codes retired by this release. A HARD delete — a replaceable published catalog has nothing to
  // tombstone (see the migration header).
  const staleDeleted = await db('icd10_codes').where('release_year', '<>', opts.year).del();
  process.stdout.write(`\n[5/6] sweep     ${staleDeleted} stale rows removed\n`);

  // REINDEX — MANDATORY, not housekeeping.
  //
  // The migration creates the HNSW index on an EMPTY table, and this job then inserts 98k rows and
  // UPDATEs each one twice (upsert clears the embedding, the embed phase fills it). That churn
  // leaves the graph so degraded that it returns near-random neighbours while still *looking*
  // healthy: `EXPLAIN` shows a clean Index Scan, and every query still returns ten plausible codes.
  //
  // Measured before this step existed: `type 2 diabetes without complications` returned
  // `S91.156S Open bite of toe (0.347)` from the index while a brute-force scan of the same rows
  // returned `E11.9 (0.773)`. Rebuilding restored exact parity. ~50s for 74.7k rows.
  process.stdout.write('[6/6] reindex   rebuilding the HNSW graph after bulk load…\n');
  const reindexStart = Date.now();
  await db.raw(`REINDEX INDEX idx_icd10_codes_embedding_billable;`);
  process.stdout.write(`        done in ${((Date.now() - reindexStart) / 1000).toFixed(0)}s\n`);

  const cost = (tokens / 1_000_000) * env.embeddings.pricePer1m;
  process.stdout.write(
    `\nparsed ${rows.length}  embedded ${embedded}  stale ${staleDeleted}\n` +
      `tokens ${tokens}  est. $${cost.toFixed(2)}${env.embeddings.pricePer1m === 0 ? ' (price env unset)' : ''}  ` +
      `elapsed ${((Date.now() - startedAt) / 60_000).toFixed(1)}m\n`,
  );
  logger.info('ICD-10 ingestion complete', {parsed: rows.length, embedded, staleDeleted, tokens, year: opts.year});
  return 0;
}

// The embedding is cleared ONLY when the chunk changed — the whole point of `chunk_sha256`.
// Clearing it unconditionally would re-embed all 98k rows on every run. The three provenance
// columns move WITH the vector, because the migration's CHECK makes them a biconditional.
async function upsertBatch(rows: Icd10IngestRow[], year: number): Promise<void> {
  const payload = rows.map((row) => ({
    code: row.code,
    code_dotless: row.codeDotless,
    description: row.description,
    short_description: row.shortDescription,
    is_billable: row.isBillable,
    chapter_number: row.chapterNumber,
    chapter_desc: row.chapterDesc,
    section_id: row.sectionId,
    section_desc: row.sectionDesc,
    parent_code: row.parentCode,
    inclusion_terms: row.inclusionTerms,
    index_terms: row.indexTerms,
    chunk_text: row.chunkText,
    chunk_sha256: row.chunkSha256,
    release_year: year,
  }));

  const keep = 'icd10_codes.chunk_sha256 = EXCLUDED.chunk_sha256';
  await db.raw(
    `
      ? ON CONFLICT (code) DO UPDATE SET
          code_dotless = EXCLUDED.code_dotless,
          description = EXCLUDED.description,
          short_description = EXCLUDED.short_description,
          is_billable = EXCLUDED.is_billable,
          chapter_number = EXCLUDED.chapter_number,
          chapter_desc = EXCLUDED.chapter_desc,
          section_id = EXCLUDED.section_id,
          section_desc = EXCLUDED.section_desc,
          parent_code = EXCLUDED.parent_code,
          inclusion_terms = EXCLUDED.inclusion_terms,
          index_terms = EXCLUDED.index_terms,
          chunk_text = EXCLUDED.chunk_text,
          chunk_sha256 = EXCLUDED.chunk_sha256,
          release_year = EXCLUDED.release_year,
          updated_at = NOW(),
          embedding = CASE WHEN ${keep} THEN icd10_codes.embedding END,
          embedding_model = CASE WHEN ${keep} THEN icd10_codes.embedding_model END,
          embedding_dimensions = CASE WHEN ${keep} THEN icd10_codes.embedding_dimensions END,
          embedded_at = CASE WHEN ${keep} THEN icd10_codes.embedded_at END
    `,
    [db('icd10_codes').insert(payload)],
  );
}

// Bounded retry around one batch — deliberately HERE and not in EmbeddingsClient.
//
// The client stays single-attempt because the REQUEST path is cached and user-facing: one extra
// try there costs latency a doctor waits on, and a cache miss is cheap. This job is the opposite —
// it runs for ~15 minutes across ~200 batches, so a single transient `APIConnectionTimeoutError`
// would otherwise abort the whole run. (It did, at 15,360/98,186, on the first full attempt.)
//
// Resumability means a re-run loses nothing, but an operator job that needs babysitting through
// normal network flakiness is a job that will be run wrong.
async function embedBatchWithRetry(
  client: EmbeddingsClient,
  texts: string[],
  attempts = 4,
): Promise<{vectors: number[][]; usage: {totalTokens: number}}> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await client.embedBatch(texts);
    } catch (err) {
      if (attempt >= attempts) throw err;
      // Linear backoff — the failure we actually hit is a timeout on a large batch, not a rate
      // limit, so aggressive exponential waiting buys nothing.
      const waitMs = attempt * 5_000;
      process.stdout.write(
        `\n        batch failed (${err instanceof Error ? err.message : 'unknown'}) — ` +
          `retry ${attempt}/${attempts - 1} in ${waitMs / 1000}s\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

async function countPending(): Promise<number> {
  const {rows} = await db.raw<{rows: Array<{count: string}>}>(
    `SELECT COUNT(*)::text AS count FROM icd10_codes WHERE embedding IS NULL;`,
  );
  return Number(rows[0]?.count ?? 0);
}

// The resume scan, served by idx_icd10_codes_pending_embedding. Ordered by id so a crashed run
// resumes deterministically rather than re-walking rows it already paid for.
async function nextPending(batch: number): Promise<Icd10PendingRow[]> {
  const {rows} = await db.raw<{rows: Icd10PendingRow[]}>(
    `SELECT id, code, chunk_text FROM icd10_codes WHERE embedding IS NULL ORDER BY id LIMIT ?;`,
    [batch],
  );
  return rows;
}

// One UNNEST statement per batch rather than N UPDATEs — at 512 rows, per-statement latency would
// otherwise dominate the embedding call. `embedding_dimensions` is written from the actual vector
// length, not config, so a mismatch shows up in the data instead of being assumed away.
async function writeVectors(pending: Icd10PendingRow[], vectors: number[][]): Promise<void> {
  if (pending.length !== vectors.length) {
    // The seam already guarantees this; the failure it guards against — vectors attached to the
    // wrong codes — is silent and permanent, so it is worth asserting twice.
    throw new Error(`embedding count mismatch: ${pending.length} rows, ${vectors.length} vectors`);
  }
  await db.raw(
    `
      UPDATE icd10_codes AS t
         SET embedding = v.embedding::halfvec(1536),
             embedding_model = ?,
             embedding_dimensions = ?,
             embedded_at = NOW(),
             updated_at = NOW()
        FROM (SELECT UNNEST(?::bigint[]) AS id, UNNEST(?::text[]) AS embedding) AS v
       WHERE t.id = v.id
    `,
    [
      env.embeddings.model,
      vectors[0]?.length ?? env.embeddings.dimensions,
      pending.map((r) => r.id),
      vectors.map((v) => `[${v.join(',')}]`),
    ],
  );
}

main()
  .then(async (code) => {
    await db.destroy();
    process.exit(code);
  })
  .catch(async (err: unknown) => {
    logger.error('ICD-10 ingestion failed', {error: err instanceof Error ? err.message : String(err)});
    await db.destroy();
    process.exit(1);
  });
