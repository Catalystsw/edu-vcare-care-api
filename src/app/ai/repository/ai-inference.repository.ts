import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {AiInference} from '../entity/ai-inference.entity';
import {InvalidCursorError} from '../errors';
import type {
  AiInferenceCursor,
  AiInferencePageParams,
  AiInferenceRow,
  NewAiInference,
  Page,
  PurgeBatchResult,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4). Adding a column to the table must be a
// deliberate decision to expose it, not an accident of a wildcard.
const AI_INFERENCE_COLUMNS = [
  'id',
  'public_id',
  'kind',
  'requested_by_user_id',
  'input_sha256',
  'input_chars',
  'status',
  'output',
  'error_code',
  'red_flag',
  'model',
  'prompt_version',
  'input_tokens',
  'output_tokens',
  'latency_ms',
  'created_at',
] as const;

function toEntity(row: AiInferenceRow): AiInference {
  return new AiInference({
    id: Number(row.id),
    publicId: row.public_id,
    kind: row.kind,
    requestedByUserId: Number(row.requested_by_user_id),
    inputSha256: row.input_sha256,
    inputChars: Number(row.input_chars),
    status: row.status,
    output: row.output ?? null,
    errorCode: row.error_code,
    redFlag: row.red_flag,
    model: row.model,
    promptVersion: row.prompt_version,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    latencyMs: Number(row.latency_ms),
    createdAt: row.created_at,
  });
}

// Opaque keyset cursor over the fixed (created_at DESC, id DESC) ordering.
function encodeCursor(cursor: AiInferenceCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): AiInferenceCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as AiInferenceCursor).createdAt === 'string' &&
      typeof (parsed as AiInferenceCursor).id === 'number'
    ) {
      return parsed as AiInferenceCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}

// Append-only INSERT (ai spec §2.1). Composes into the caller's trx via `conn` so the row and its
// audit entry commit or roll back together — no unaudited AI output ever reaches a user (rule 17).
//
// `red_flag` is written explicitly on every path (the column has no default), and `output` is
// serialized to JSON for the jsonb column. The two biconditional CHECKs are the DB's guarantee that
// a "succeeded" row has a result and a failed one carries a code.
export async function insertAiInference(
  data: NewAiInference,
  conn: Knex = db,
): Promise<AiInference> {
  const [row] = (await conn('ai_inferences')
    .insert({
      kind: data.kind,
      requested_by_user_id: data.requestedByUserId,
      input_sha256: data.inputSha256,
      input_chars: data.inputChars,
      status: data.status,
      output: data.output === null ? null : JSON.stringify(data.output),
      error_code: data.errorCode,
      red_flag: data.redFlag,
      model: data.model,
      prompt_version: data.promptVersion,
      input_tokens: data.inputTokens,
      output_tokens: data.outputTokens,
      latency_ms: data.latencyMs,
    })
    .returning([...AI_INFERENCE_COLUMNS])) as AiInferenceRow[];
  return toEntity(row);
}

// The caller's OWN history — a SCOPED query (`WHERE requested_by_user_id = :me`), never a
// fetch-then-compare (ai spec rule 18). There is no by-id read path in this module, so nothing
// exists whose existence could leak; a cursor pointing at another user's row simply yields an
// empty page.
//
// Index-backed end to end by idx_ai_inferences_requested_by_user_id_created_at (equality column
// first, then the range/sort columns including `id`). Fetches limit+1 to compute `hasMore` without
// a COUNT.
export async function listAiInferencesByUser(
  userId: number,
  page: AiInferencePageParams,
  conn: Knex = db,
): Promise<Page<AiInference>> {
  const query = conn('ai_inferences')
    .select(AI_INFERENCE_COLUMNS)
    .where('requested_by_user_id', userId);

  if (page.cursor) {
    const {createdAt, id} = decodeCursor(page.cursor);
    // Row-value keyset: everything strictly "older" in the (created_at DESC, id DESC) order.
    query.whereRaw('(created_at, id) < (?, ?)', [createdAt, id]);
  }

  query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(page.limit + 1);

  const rows = (await query) as AiInferenceRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    nextCursor = encodeCursor({createdAt: last.createdAt.toISOString(), id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}

// One retention batch — a HARD delete (ai spec §15.2). The only delete path in the module, and it is
// reachable only from scripts/purge-ai-inferences.ts: the service itself never deletes and runs no
// timer.
//
//   • `make_interval(days => ?)` keeps the interval PARAMETERIZED — no string-built SQL, even though
//     `days` is an integer we validated.
//   • the inner SELECT is index-backed by idx_ai_inferences_created_at and bounded by LIMIT, so one
//     batch is one bounded statement rather than a table-sized transaction.
//   • `FOR UPDATE SKIP LOCKED` makes two overlapping runs safe instead of deadlocked.
//   • `RETURNING` yields the purged token totals for the summary at no extra query cost.
export async function deleteAiInferencesOlderThan(
  days: number,
  batch: number,
  conn: Knex = db,
): Promise<PurgeBatchResult> {
  const result = (await conn.raw(
    `DELETE FROM ai_inferences
      WHERE id IN (
        SELECT id FROM ai_inferences
         WHERE created_at < NOW() - make_interval(days => ?)
         ORDER BY created_at
         LIMIT ?
         FOR UPDATE SKIP LOCKED
      )
     RETURNING input_tokens, output_tokens`,
    [days, batch],
  )) as {rows: Array<{input_tokens: number; output_tokens: number}>};

  const rows = result.rows ?? [];
  return {
    deleted: rows.length,
    inputTokens: rows.reduce((sum, r) => sum + Number(r.input_tokens), 0),
    outputTokens: rows.reduce((sum, r) => sum + Number(r.output_tokens), 0),
  };
}

// Dry-run counterpart: how many rows WOULD the same predicate remove? Used by `--dry-run` so the
// flag can never issue a DELETE (ai spec §15.1).
export async function countAiInferencesOlderThan(
  days: number,
  conn: Knex = db,
): Promise<number> {
  const result = (await conn.raw(
    `SELECT COUNT(*)::bigint AS count
       FROM ai_inferences
      WHERE created_at < NOW() - make_interval(days => ?)`,
    [days],
  )) as {rows: Array<{count: string | number}>};
  return Number(result.rows[0]?.count ?? 0);
}
