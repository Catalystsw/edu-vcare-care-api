import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {Consultation} from '../entity/consultation.entity';
import {ACTIVE_STATUSES} from '../enums';
import {InvalidCursorError} from '../errors';
import type {
  ConsultationCursor,
  ConsultationPageParams,
  ConsultationRow,
  InsertConsultationInput,
  InstantWindow,
  ListScope,
  Page,
  UpdateConsultationInput,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16). Qualified with the `c` alias so
// the read helpers can LEFT JOIN the related tables for their public_ids without ambiguity.
const CONSULTATION_COLUMNS = [
  'c.id',
  'c.public_id',
  'c.doctor_id',
  'c.patient_id',
  'c.type_id',
  'c.starts_at',
  'c.ends_at',
  'c.duration_minutes',
  'c.price_amount',
  'c.currency',
  'c.status',
  'c.complaint_text',
  'c.patient_timezone',
  'c.meeting_url',
  'c.joined_at',
  'c.cancel_reason',
  'c.cancelled_by',
  'c.created_at',
  'c.updated_at',
] as const;

// The public-id joins appended to every read projection (spec §3.3 — external addressing by UUID).
// One index-backed join each; no N+1.
const PUBLIC_ID_JOINS = [
  'dp.public_id as doctor_public_id',
  'pp.public_id as patient_public_id',
  'ct.public_id as type_public_id',
  'dp.user_id as doctor_user_id',
  'pp.user_id as patient_user_id',
] as const;

const READ_COLUMNS = [...CONSULTATION_COLUMNS, ...PUBLIC_ID_JOINS];

function base(conn: Knex): Knex.QueryBuilder {
  return conn('consultations as c')
    .leftJoin('doctor_profiles as dp', 'dp.id', 'c.doctor_id')
    .leftJoin('patient_profiles as pp', 'pp.id', 'c.patient_id')
    .leftJoin('consultation_types as ct', 'ct.id', 'c.type_id');
}

function toEntity(row: ConsultationRow): Consultation {
  return new Consultation({
    id: Number(row.id),
    publicId: row.public_id,
    doctorId: Number(row.doctor_id),
    patientId: Number(row.patient_id),
    typeId: Number(row.type_id),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    durationMinutes: Number(row.duration_minutes),
    priceAmount: Number(row.price_amount),
    currency: row.currency,
    status: row.status,
    complaintText: row.complaint_text,
    patientTimezone: row.patient_timezone,
    meetingUrl: row.meeting_url,
    joinedAt: row.joined_at,
    cancelReason: row.cancel_reason,
    cancelledBy: row.cancelled_by === null ? null : Number(row.cancelled_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    doctorPublicId: row.doctor_public_id ?? '',
    patientPublicId: row.patient_public_id ?? '',
    typePublicId: row.type_public_id ?? '',
    doctorUserId: row.doctor_user_id === undefined ? 0 : Number(row.doctor_user_id),
    patientUserId: row.patient_user_id === undefined ? 0 : Number(row.patient_user_id),
  });
}

// Opaque keyset cursor over (sortColumn, id).
function encodeCursor(cursor: ConsultationCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ConsultationCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as ConsultationCursor).value === 'string' &&
      typeof (parsed as ConsultationCursor).id === 'number'
    ) {
      return parsed as ConsultationCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}

// INSERT a fully-computed booking (all snapshots resolved by the service), RETURNING the row.
// Composes into the caller's transaction via `conn` so the insert + cache invalidation are
// all-or-nothing (spec §4.1 rule 8). A doctor overlap raises SQLSTATE 23P01 from
// excl_consultations_no_overlap — the service maps it to 409 (spec §4.1 rule 1). The RETURNING row
// carries no joins; the service sets the public ids from the already-loaded profiles/type.
export async function insertConsultation(
  input: InsertConsultationInput,
  conn: Knex = db,
): Promise<Consultation> {
  const [row] = (await conn('consultations')
    .insert({
      doctor_id: input.doctorId,
      patient_id: input.patientId,
      type_id: input.typeId,
      starts_at: input.startsAt,
      ends_at: input.endsAt,
      duration_minutes: input.durationMinutes,
      price_amount: input.priceAmount,
      currency: input.currency,
      status: input.status,
      complaint_text: input.complaintText,
      patient_timezone: input.patientTimezone,
    })
    .returning('*')) as ConsultationRow[];
  return toEntity(row);
}

// External-id lookup with public-id joins — index-backed by uq_consultations_public_id. Serves
// GET /consultations/{id} and the read-back after any lifecycle write.
export async function findByPublicId(
  publicId: string,
  conn: Knex = db,
): Promise<Consultation | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('c.public_id', publicId)
    .first()) as ConsultationRow | undefined;
  return row ? toEntity(row) : null;
}

// Row-locking lookup for the lifecycle/reschedule/cancel transactions (SELECT ... FOR UPDATE on
// the consultation row). The FOR UPDATE targets `c` only (OF c) so the LEFT-JOINed reference rows
// are not locked. Returns the joined entity.
export async function lockByPublicId(
  publicId: string,
  conn: Knex,
): Promise<Consultation | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('c.public_id', publicId)
    .forUpdate('c')
    .first()) as ConsultationRow | undefined;
  return row ? toEntity(row) : null;
}

// Apply a service-built lifecycle patch, bumping updated_at, RETURNING the fresh JOINED row so the
// controller can emit public ids. Snapshot columns are structurally absent from the patch.
export async function updateConsultation(
  id: number,
  patch: UpdateConsultationInput,
  conn: Knex = db,
): Promise<Consultation> {
  const update: Record<string, unknown> = {updated_at: conn.fn.now()};
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.startsAt !== undefined) update.starts_at = patch.startsAt;
  if (patch.endsAt !== undefined) update.ends_at = patch.endsAt;
  if (patch.meetingUrl !== undefined) update.meeting_url = patch.meetingUrl;
  if (patch.joinedAt !== undefined) update.joined_at = patch.joinedAt;
  if (patch.cancelReason !== undefined) update.cancel_reason = patch.cancelReason;
  if (patch.cancelledBy !== undefined) update.cancelled_by = patch.cancelledBy;

  await conn('consultations').where('id', id).update(update);
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('c.id', id)
    .first()) as ConsultationRow;
  return toEntity(row);
}

// The care-relationship probe (patients' ConsultationRelationshipPort). EXISTS a consultation for
// this doctor + patient in one of `statuses`? Index-backed by idx_consultations_doctor_id_patient_id.
export async function existsRelationship(
  doctorId: number,
  patientId: number,
  statuses: string[],
  conn: Knex = db,
): Promise<boolean> {
  if (statuses.length === 0) return false;
  const row = (await conn('consultations')
    .select('id')
    .where('doctor_id', doctorId)
    .where('patient_id', patientId)
    .whereIn('status', statuses)
    .first()) as {id: string | number} | undefined;
  return row !== undefined;
}

// The doctor's ACTIVE bookings overlapping [from, to) — the discovery/slot-subtraction seam
// (getBookedForDoctor). Index-backed by idx_consultations_doctor_id_starts_at. Ordered starts_at
// asc; no pagination (a bounded availability window). Includes joins for symmetry.
export async function findActiveForDoctor(
  doctorId: number,
  window: InstantWindow,
  conn: Knex = db,
): Promise<Consultation[]> {
  const rows = (await base(conn)
    .select(READ_COLUMNS)
    .where('c.doctor_id', doctorId)
    .whereIn('c.status', ACTIVE_STATUSES as unknown as string[])
    .where('c.starts_at', '<', window.to)
    .where('c.ends_at', '>', window.from)
    .orderBy('c.starts_at', 'asc')) as ConsultationRow[];
  return rows.map(toEntity);
}

// The doctor's FUTURE active bookings (starts_at >= from, active states) — the admin-suspension
// follow-up seam (spec §13.7; getFutureActiveForDoctor). Index-backed by
// idx_consultations_doctor_id_starts_at. Ordered starts_at asc; no pagination (a bounded review
// list an admin acts on). Includes joins for symmetry / public-id surfacing.
export async function findFutureActiveForDoctor(
  doctorId: number,
  from: Date,
  conn: Knex = db,
): Promise<Consultation[]> {
  const rows = (await base(conn)
    .select(READ_COLUMNS)
    .where('c.doctor_id', doctorId)
    .whereIn('c.status', ACTIVE_STATUSES as unknown as string[])
    .where('c.starts_at', '>=', from)
    .orderBy('c.starts_at', 'asc')) as ConsultationRow[];
  return rows.map(toEntity);
}

// Cursor-paginated participant list (spec §3.2). Scoped to the caller's doctor_id OR patient_id,
// optional status filter; keyset over (sortBy, id) with the requested order.
export async function listForParticipant(
  scope: ListScope,
  page: ConsultationPageParams,
  conn: Knex = db,
): Promise<Page<Consultation>> {
  const query = base(conn).select(READ_COLUMNS).where(`c.${scope.column}`, scope.profileId);
  if (scope.status !== undefined) query.where('c.status', scope.status);
  return runCursor(query, page, conn);
}

// The caller-doctor's waiting-room: status='waiting', starts_at asc (spec §3.2). Cursor-paginated.
export async function listWaitingRoom(
  doctorId: number,
  page: ConsultationPageParams,
  conn: Knex = db,
): Promise<Page<Consultation>> {
  const query = base(conn)
    .select(READ_COLUMNS)
    .where('c.doctor_id', doctorId)
    .where('c.status', 'waiting');
  return runCursor(query, {...page, sortBy: 'starts_at', sortOrder: 'asc'}, conn);
}

// The caller-doctor's calendar over [from, to) (spec §3.2) — all statuses, starts_at asc.
export async function listCalendar(
  doctorId: number,
  window: InstantWindow,
  page: ConsultationPageParams,
  conn: Knex = db,
): Promise<Page<Consultation>> {
  const query = base(conn)
    .select(READ_COLUMNS)
    .where('c.doctor_id', doctorId)
    .where('c.starts_at', '>=', window.from)
    .where('c.starts_at', '<', window.to);
  return runCursor(query, {...page, sortBy: 'starts_at', sortOrder: 'asc'}, conn);
}

// Shared keyset-pagination tail: fetch limit+1, compute hasMore/nextCursor over (sortBy, id).
async function runCursor(
  query: Knex.QueryBuilder,
  page: ConsultationPageParams,
  _conn: Knex,
): Promise<Page<Consultation>> {
  const sortCol = `c.${page.sortBy}`;
  const op = page.sortOrder === 'asc' ? '>' : '<';

  if (page.cursor) {
    const {value, id} = decodeCursor(page.cursor);
    query.whereRaw(`(${sortCol}, c.id) ${op} (?, ?)`, [value, id]);
  }

  query.orderBy(sortCol, page.sortOrder).orderBy('c.id', page.sortOrder).limit(page.limit + 1);

  const rows = (await query) as ConsultationRow[];
  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    const sortValue = page.sortBy === 'starts_at' ? last.startsAt : last.createdAt;
    nextCursor = encodeCursor({value: sortValue.toISOString(), id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}
