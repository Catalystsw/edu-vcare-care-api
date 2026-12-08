import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {ConsultationType} from '../entity/consultation-type.entity';
import type {
  ConsultationTypeRow,
  CreateConsultationTypeInput,
  UpdateConsultationTypeInput,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const CONSULTATION_TYPE_COLUMNS = [
  'id',
  'public_id',
  'doctor_id',
  'name',
  'duration_minutes',
  'price',
  'created_at',
  'updated_at',
  'deleted_at',
] as const;

function toEntity(row: ConsultationTypeRow): ConsultationType {
  return new ConsultationType({
    id: Number(row.id),
    publicId: row.public_id,
    doctorId: Number(row.doctor_id),
    name: row.name,
    durationMinutes: Number(row.duration_minutes),
    price: Number(row.price),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

// All of a doctor's active (non-deleted) types, ordered by created_at — index-backed on
// idx_consultation_types_doctor_id (partial WHERE deleted_at IS NULL). Unpaginated (bounded).
export async function findByDoctorId(
  doctorId: number,
  conn: Knex = db,
): Promise<ConsultationType[]> {
  const rows = (await conn('consultation_types')
    .select(CONSULTATION_TYPE_COLUMNS)
    .where('doctor_id', doctorId)
    .whereNull('deleted_at')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')) as ConsultationTypeRow[];
  return rows.map(toEntity);
}

// BATCHED variant of `findByDoctorId` for MANY doctors in ONE query — grouped by doctor_id.
// Exists purely to kill an N+1: the booking agent's `search_doctors` tool renders five doctors WITH
// their offerings on every turn, and one query per doctor would be five round trips on a hot,
// LLM-driven path (docs/booking-agent/spec.md §7). Same index as the single-doctor read —
// idx_consultation_types_doctor_id, partial WHERE deleted_at IS NULL — because `whereIn` on the
// leading column is still an index scan. An empty input short-circuits without touching the DB.
export async function findByDoctorIds(
  doctorIds: readonly number[],
  conn: Knex = db,
): Promise<Map<number, ConsultationType[]>> {
  const grouped = new Map<number, ConsultationType[]>();
  if (doctorIds.length === 0) return grouped;

  const rows = (await conn('consultation_types')
    .select(CONSULTATION_TYPE_COLUMNS)
    .whereIn('doctor_id', [...new Set(doctorIds)])
    .whereNull('deleted_at')
    .orderBy('doctor_id', 'asc')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')) as ConsultationTypeRow[];

  for (const row of rows) {
    const type = toEntity(row);
    const bucket = grouped.get(type.doctorId);
    if (bucket) bucket.push(type);
    else grouped.set(type.doctorId, [type]);
  }
  return grouped;
}

// Ownership-scoped read by public_id — active rows only. Cross-owner access returns null so the
// service can 404 (spec §4 rule 8).
export async function findByDoctorAndPublicId(
  doctorId: number,
  publicId: string,
  conn: Knex = db,
): Promise<ConsultationType | null> {
  const row = (await conn('consultation_types')
    .select(CONSULTATION_TYPE_COLUMNS)
    .where('doctor_id', doctorId)
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .first()) as ConsultationTypeRow | undefined;
  return row ? toEntity(row) : null;
}

// Ownership-scoped read by numeric id (the slot half / booking address types by id) — active only.
export async function findByDoctorAndId(
  doctorId: number,
  id: number,
  conn: Knex = db,
): Promise<ConsultationType | null> {
  const row = (await conn('consultation_types')
    .select(CONSULTATION_TYPE_COLUMNS)
    .where('doctor_id', doctorId)
    .where('id', id)
    .whereNull('deleted_at')
    .first()) as ConsultationTypeRow | undefined;
  return row ? toEntity(row) : null;
}

// INSERT a service-validated type, RETURNING the created row.
export async function insertConsultationType(
  input: CreateConsultationTypeInput,
  conn: Knex = db,
): Promise<ConsultationType> {
  const [row] = (await conn('consultation_types')
    .insert({
      doctor_id: input.doctorId,
      name: input.name,
      duration_minutes: input.durationMinutes,
      price: input.price,
    })
    .returning(CONSULTATION_TYPE_COLUMNS as unknown as string[])) as ConsultationTypeRow[];
  return toEntity(row);
}

// Apply a partial patch to an owned, active row, bumping updated_at, RETURNING the fresh row.
export async function updateConsultationType(
  id: number,
  patch: UpdateConsultationTypeInput,
  conn: Knex = db,
): Promise<ConsultationType> {
  const update: Record<string, unknown> = {updated_at: conn.fn.now()};
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.durationMinutes !== undefined) update.duration_minutes = patch.durationMinutes;
  if (patch.price !== undefined) update.price = patch.price;

  const [row] = (await conn('consultation_types')
    .where('id', id)
    .whereNull('deleted_at')
    .update(update)
    .returning(CONSULTATION_TYPE_COLUMNS as unknown as string[])) as ConsultationTypeRow[];
  return toEntity(row);
}
