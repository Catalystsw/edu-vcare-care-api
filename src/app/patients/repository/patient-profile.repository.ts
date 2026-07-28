import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {PatientProfile} from '../entity/patient-profile.entity';
import type {PatientProfileInsert, PatientProfilePatch, PatientProfileRow} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16). `date_of_birth` is cast to text
// so pg returns a stable `YYYY-MM-DD` string regardless of the connection's date parser.
const PATIENT_PROFILE_COLUMNS = [
  'id',
  'public_id',
  'user_id',
  db.raw("to_char(date_of_birth, 'YYYY-MM-DD') as date_of_birth"),
  'gender',
  'blood_type',
  'allergies',
  'chronic_conditions',
  'timezone',
  'created_at',
  'updated_at',
  'deleted_at',
];

function toEntity(row: PatientProfileRow): PatientProfile {
  return new PatientProfile({
    id: Number(row.id),
    publicId: row.public_id,
    userId: Number(row.user_id),
    dateOfBirth: row.date_of_birth,
    gender: row.gender,
    bloodType: row.blood_type,
    allergies: row.allergies,
    chronicConditions: row.chronic_conditions,
    timezone: row.timezone,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

// Active-profile lookup by Identity user_id — index-backed by uq_patient_profiles_user_id
// (WHERE deleted_at IS NULL). Serves GET/PATCH /patients/me and the ownership check.
export async function findByUserId(
  userId: number,
  conn: Knex = db,
): Promise<PatientProfile | null> {
  const row = (await conn('patient_profiles')
    .select(PATIENT_PROFILE_COLUMNS)
    .where('user_id', userId)
    .whereNull('deleted_at')
    .first()) as PatientProfileRow | undefined;
  return row ? toEntity(row) : null;
}

// Active-profile lookup by external public_id — index-backed by uq_patient_profiles_public_id.
// Serves GET /patients/{id} and GET /patients/{id}/records target resolution.
export async function findByPublicId(
  publicId: string,
  conn: Knex = db,
): Promise<PatientProfile | null> {
  const row = (await conn('patient_profiles')
    .select(PATIENT_PROFILE_COLUMNS)
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .first()) as PatientProfileRow | undefined;
  return row ? toEntity(row) : null;
}

// Lazy-create the profile (spec §4 rule 1). A concurrent second create trips
// uq_patient_profiles_user_id (WHERE deleted_at IS NULL); the service catches that 23505 and
// re-reads (spec §4 rule 3). `id`/`public_id`/timestamps are DB-assigned, never client-supplied.
export async function insertProfile(
  data: PatientProfileInsert,
  conn: Knex = db,
): Promise<PatientProfile> {
  const [row] = (await conn('patient_profiles')
    .insert(data)
    .returning(PATIENT_PROFILE_COLUMNS)) as PatientProfileRow[];
  return toEntity(row);
}

// In-place update of the caller's active profile, bumping updated_at. Only whitelisted profile
// columns are written (spec §4 rule 7). Scoped by user_id + deleted_at IS NULL so it can only
// ever touch the caller's own row.
export async function updateByUserId(
  userId: number,
  patch: PatientProfilePatch,
  conn: Knex = db,
): Promise<PatientProfile> {
  const [row] = (await conn('patient_profiles')
    .update({...patch, updated_at: conn.fn.now()})
    .where('user_id', userId)
    .whereNull('deleted_at')
    .returning(PATIENT_PROFILE_COLUMNS)) as PatientProfileRow[];
  return toEntity(row);
}
