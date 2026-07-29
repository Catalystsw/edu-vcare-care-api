import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {AuditLog} from '../entity/audit-log.entity';
import {InvalidCursorError} from '../errors';
import type {
  AuditEntry,
  AuditLogCursor,
  AuditLogFilter,
  AuditLogPageParams,
  AuditLogRow,
  Page,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const AUDIT_LOG_COLUMNS = [
  'id',
  'actor_user_id',
  'action',
  'entity_type',
  'entity_id',
  'metadata',
  'created_at',
] as const;

function toEntity(row: AuditLogRow): AuditLog {
  return new AuditLog({
    id: Number(row.id),
    actorUserId: Number(row.actor_user_id),
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id === null ? null : Number(row.entity_id),
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
  });
}

// Opaque keyset cursor over (created_at DESC, id DESC).
function encodeCursor(cursor: AuditLogCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): AuditLogCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as AuditLogCursor).createdAt === 'string' &&
      typeof (parsed as AuditLogCursor).id === 'number'
    ) {
      return parsed as AuditLogCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}

// Append-only INSERT (spec §4.1). Composes into a caller-supplied trx via `conn` so the audit
// row commits/rolls back atomically with the audited write; omit `conn` to write on shared db.
// `metadata` is serialized to JSON for the jsonb column.
export async function insertAuditLog(entry: AuditEntry, conn: Knex = db): Promise<void> {
  await conn('audit_logs').insert({
    actor_user_id: entry.actorUserId,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    metadata: JSON.stringify(entry.metadata ?? {}),
  });
}

// Keyset SELECT with AND-combined, index-backed filters and fixed (created_at DESC, id DESC)
// ordering (spec §3, §4.6, §4.7). Fetches limit+1 to compute `hasMore` without a COUNT.
// Filters are applied through Knex parameter binding (`where`) — never string-concatenated.
export async function queryAuditLogs(
  filter: AuditLogFilter,
  page: AuditLogPageParams,
  conn: Knex = db,
): Promise<Page<AuditLog>> {
  const query = conn('audit_logs').select(AUDIT_LOG_COLUMNS);

  if (filter.entityType !== undefined) query.where('entity_type', filter.entityType);
  if (filter.entityId !== undefined) query.where('entity_id', filter.entityId);
  if (filter.actorUserId !== undefined) query.where('actor_user_id', filter.actorUserId);
  if (filter.action !== undefined) query.where('action', filter.action);

  if (page.cursor) {
    const {createdAt, id} = decodeCursor(page.cursor);
    // Row-value keyset: everything strictly "older" in the (created_at DESC, id DESC) order.
    query.whereRaw('(created_at, id) < (?, ?)', [createdAt, id]);
  }

  query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(page.limit + 1);

  const rows = (await query) as AuditLogRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    nextCursor = encodeCursor({createdAt: last.createdAt.toISOString(), id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}
