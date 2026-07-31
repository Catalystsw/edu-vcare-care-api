import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {AiInference} from '../entity/ai-inference.entity';
import {InvalidCursorError} from '../errors';
import type {
  AiInferenceCursor,
  AiInferenceListRow,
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

// `created_at` rendered as LOSSLESS microsecond-precision UTC text, aliased alongside the normal
// projection. This exists because the `pg` driver parses `timestamptz` into a JS `Date`, which holds
// only MILLISECONDS — so `row.created_at.toISOString()` cannot round-trip a value Postgres stored to
// the microsecond, and a cursor built from it silently drops every row inside that millisecond.
//
// `AT TIME ZONE 'UTC'` pins the rendering to UTC regardless of the session timezone; `.US` is the
// 6-digit microsecond field; the quoted `T`/`Z` make the result an unambiguous ISO-8601 UTC instant
// that Postgres parses back to the EXACT same value.
//
// It sits in the SELECT list, never in the WHERE clause, so it is evaluated only for the (at most
// limit+1) rows actually returned and cannot affect index selection.
const CREATED_AT_US_SQL = `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_us`;

// Accepts ISO-8601 UTC with 0-6 fractional digits — what `CREATED_AT_US_SQL` emits, plus the
// millisecond form older in-flight cursors carry.
const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

// Opaque keyset cursor over the fixed (created_at DESC, id DESC) ordering.
function encodeCursor(cursor: AiInferenceCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

// The decoded shape is VALIDATED, not just type-checked: `createdAt` is interpolated into a
// `::timestamptz` cast, so an unvalidated string would reach Postgres and raise a 22007 (a 500)
// instead of the 400 InvalidCursor the contract promises. `id` must be a safe positive integer for
// the same reason.
function decodeCursor(raw: string): AiInferenceCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as AiInferenceCursor).createdAt === 'string' &&
      CURSOR_TIMESTAMP.test((parsed as AiInferenceCursor).createdAt) &&
      Number.isSafeInteger((parsed as AiInferenceCursor).id) &&
      (parsed as AiInferenceCursor).id > 0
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
    .select(conn.raw(CREATED_AT_US_SQL))
    .where('requested_by_user_id', userId);

  if (page.cursor) {
    const {createdAt, id} = decodeCursor(page.cursor);
    // Row-value keyset: everything strictly "older" in the (created_at DESC, id DESC) order.
    //
    // The casts are on the PARAMETERS, never on the columns — `created_at`/`id` stay bare, so the
    // comparison remains index-backed by idx_ai_inferences_requested_by_user_id_created_at. Casting a
    // column here (e.g. `created_at::text`) is exactly what would turn this into a sequential scan.
    // Being explicit also removes any reliance on Postgres inferring an unknown parameter's type
    // inside a row-wise comparison.
    query.whereRaw('(created_at, id) < (?::timestamptz, ?::bigint)', [createdAt, id]);
  }

  query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(page.limit + 1);

  const rows = (await query) as AiInferenceListRow[];

  const hasMore = rows.length > page.limit;
  const pageRows = hasMore ? rows.slice(0, page.limit) : rows;
  const data = pageRows.map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && pageRows.length > 0) {
    // The cursor is built from the RAW microsecond text, not from the entity's `Date`. The entity's
    // `createdAt` has already lost the microseconds (`pg` → JS `Date` is millisecond-precision), so
    // `last.createdAt.toISOString()` would truncate the cursor and skip every row that shares the
    // truncated millisecond — the tuple comparison would never reach the `id` tie-break.
    const last = pageRows[pageRows.length - 1];
    nextCursor = encodeCursor({createdAt: last.created_at_us, id: Number(last.id)});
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
