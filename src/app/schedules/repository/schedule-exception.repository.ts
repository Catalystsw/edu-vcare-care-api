import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {ScheduleException} from '../entity/schedule-exception.entity';
import {InvalidCursorError} from '../errors';
import type {
  CreateScheduleExceptionInput,
  ExceptionWindow,
  Page,
  ScheduleExceptionCursor,
  ScheduleExceptionPageParams,
  ScheduleExceptionRow,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const SCHEDULE_EXCEPTION_COLUMNS = [
  'id',
  'public_id',
  'doctor_id',
  'date',
  'type',
  'start_time',
  'end_time',
  'reason',
  'created_at',
] as const;

function toHhMm(time: string | null): string | null {
  return time === null ? null : time.slice(0, 5);
}

// pg returns DATE as a `YYYY-MM-DD` string under the default parser; normalize a Date defensively.
function toDateString(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

function toEntity(row: ScheduleExceptionRow): ScheduleException {
  return new ScheduleException({
    id: Number(row.id),
    publicId: row.public_id,
    doctorId: Number(row.doctor_id),
    date: toDateString(row.date),
    type: row.type,
    startTime: toHhMm(row.start_time),
    endTime: toHhMm(row.end_time),
    reason: row.reason,
    createdAt: row.created_at,
  });
}

// Opaque keyset cursor over (date DESC, created_at DESC, id DESC).
function encodeCursor(cursor: ScheduleExceptionCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ScheduleExceptionCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as ScheduleExceptionCursor).date === 'string' &&
      typeof (parsed as ScheduleExceptionCursor).createdAt === 'string' &&
      typeof (parsed as ScheduleExceptionCursor).id === 'number'
    ) {
      return parsed as ScheduleExceptionCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}

// INSERT a service-validated exception (shape already enforced), RETURNING the created row.
export async function insertScheduleException(
  input: CreateScheduleExceptionInput,
  conn: Knex = db,
): Promise<ScheduleException> {
  const [row] = (await conn('schedule_exceptions')
    .insert({
      doctor_id: input.doctorId,
      date: input.date,
      type: input.type,
      start_time: input.startTime,
      end_time: input.endTime,
      reason: input.reason,
    })
    .returning(SCHEDULE_EXCEPTION_COLUMNS as unknown as string[])) as ScheduleExceptionRow[];
  return toEntity(row);
}

// Cursor-paginated list scoped to a doctor, optional [from, to) window — index-backed on
// idx_schedule_exceptions_doctor_id_date (spec §2.2, §3). Fixed (date DESC, created_at DESC,
// id DESC) keyset ordering; fetches limit+1 to compute `hasMore` without a COUNT.
export async function listScheduleExceptions(
  doctorId: number,
  window: ExceptionWindow,
  page: ScheduleExceptionPageParams,
  conn: Knex = db,
): Promise<Page<ScheduleException>> {
  const query = conn('schedule_exceptions')
    .select(SCHEDULE_EXCEPTION_COLUMNS)
    .where('doctor_id', doctorId);

  if (window.from !== undefined) query.where('date', '>=', window.from);
  if (window.to !== undefined) query.where('date', '<', window.to);

  if (page.cursor) {
    const {date, createdAt, id} = decodeCursor(page.cursor);
    query.whereRaw('(date, created_at, id) < (?, ?, ?)', [date, createdAt, id]);
  }

  query
    .orderBy('date', 'desc')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(page.limit + 1);

  const rows = (await query) as ScheduleExceptionRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    nextCursor = encodeCursor({
      date: last.date,
      createdAt: last.createdAt.toISOString(),
      id: last.id,
    });
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}

// Ownership-scoped delete by public_id — removes the row only if it belongs to `doctorId`
// (spec §4 rule 7). Returns the deleted count so the service can 404 a missing/non-owned row.
export async function deleteByPublicId(
  doctorId: number,
  publicId: string,
  conn: Knex = db,
): Promise<number> {
  return conn('schedule_exceptions')
    .where('doctor_id', doctorId)
    .where('public_id', publicId)
    .del();
}
