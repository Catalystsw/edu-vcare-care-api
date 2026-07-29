import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {DoctorProfile} from '../entity/doctor-profile.entity';
import {InvalidCursorError} from '../errors';
import type {
  CreateDoctorProfileInput,
  DoctorProfileCursor,
  DoctorProfileFilter,
  DoctorProfilePageParams,
  DoctorProfileRow,
  Page,
  UpdateDoctorProfileInput,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const DOCTOR_PROFILE_COLUMNS = [
  'id',
  'public_id',
  'user_id',
  'headline',
  'bio',
  'years_experience',
  'languages',
  'consultation_fee',
  'currency',
  'default_slot_minutes',
  'timezone',
  'verification_status',
  'is_accepting_patients',
  'created_at',
  'updated_at',
  'deleted_at',
] as const;

function toEntity(row: DoctorProfileRow): DoctorProfile {
  return new DoctorProfile({
    id: Number(row.id),
    publicId: row.public_id,
    userId: Number(row.user_id),
    headline: row.headline,
    bio: row.bio,
    yearsExperience: Number(row.years_experience),
    languages: row.languages,
    consultationFee: Number(row.consultation_fee),
    currency: row.currency,
    defaultSlotMinutes: Number(row.default_slot_minutes),
    timezone: row.timezone,
    verificationStatus: row.verification_status,
    isAcceptingPatients: row.is_accepting_patients,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

// Opaque keyset cursor over (created_at DESC, id DESC) for the US2/US3 list surface.
function encodeCursor(cursor: DoctorProfileCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): DoctorProfileCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as DoctorProfileCursor).createdAt === 'string' &&
      typeof (parsed as DoctorProfileCursor).id === 'number'
    ) {
      return parsed as DoctorProfileCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}

// INSERT a new profile, RETURNING the created row (spec §4.1). Composes into a caller trx via
// `conn` so profile + specialty linkage are all-or-nothing (spec §4.9). A concurrent duplicate
// raises the uq_doctor_profiles_user_id unique-violation (pg 23505) — the service maps it to 409.
export async function insertDoctorProfile(
  input: CreateDoctorProfileInput,
  conn: Knex = db,
): Promise<DoctorProfile> {
  const [row] = (await conn('doctor_profiles')
    .insert({
      user_id: input.userId,
      headline: input.headline,
      bio: input.bio,
      years_experience: input.yearsExperience,
      languages: input.languages,
      consultation_fee: input.consultationFee,
      currency: input.currency,
      default_slot_minutes: input.defaultSlotMinutes,
      timezone: input.timezone,
      verification_status: input.verificationStatus,
      is_accepting_patients: input.isAcceptingPatients,
    })
    .returning(DOCTOR_PROFILE_COLUMNS as unknown as string[])) as DoctorProfileRow[];
  return toEntity(row);
}

// Ownership lookup by the JWT subject's numeric user_id — the only path to a profile on the
// self-service routes (spec §4.3). Excludes soft-deleted rows.
export async function findByUserId(
  userId: number,
  conn: Knex = db,
): Promise<DoctorProfile | null> {
  const row = (await conn('doctor_profiles')
    .select(DOCTOR_PROFILE_COLUMNS)
    .where('user_id', userId)
    .whereNull('deleted_at')
    .first()) as DoctorProfileRow | undefined;
  return row ? toEntity(row) : null;
}

// External-id lookup (US2/US3 address a doctor by public_id). Excludes soft-deleted rows.
export async function findByPublicId(
  publicId: string,
  conn: Knex = db,
): Promise<DoctorProfile | null> {
  const row = (await conn('doctor_profiles')
    .select(DOCTOR_PROFILE_COLUMNS)
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .first()) as DoctorProfileRow | undefined;
  return row ? toEntity(row) : null;
}

// Internal numeric-id lookup (used by setVerificationStatus when given a numeric id).
export async function findById(id: number, conn: Knex = db): Promise<DoctorProfile | null> {
  const row = (await conn('doctor_profiles')
    .select(DOCTOR_PROFILE_COLUMNS)
    .where('id', id)
    .whereNull('deleted_at')
    .first()) as DoctorProfileRow | undefined;
  return row ? toEntity(row) : null;
}

// Apply a partial patch (PATCH /doctors/me), bumping updated_at, RETURNING the fresh row.
export async function updateDoctorProfile(
  id: number,
  patch: UpdateDoctorProfileInput,
  conn: Knex = db,
): Promise<DoctorProfile> {
  const update: Record<string, unknown> = {updated_at: conn.fn.now()};
  if (patch.headline !== undefined) update.headline = patch.headline;
  if (patch.bio !== undefined) update.bio = patch.bio;
  if (patch.yearsExperience !== undefined) update.years_experience = patch.yearsExperience;
  if (patch.languages !== undefined) update.languages = patch.languages;
  if (patch.consultationFee !== undefined) update.consultation_fee = patch.consultationFee;
  if (patch.currency !== undefined) update.currency = patch.currency;
  if (patch.defaultSlotMinutes !== undefined) update.default_slot_minutes = patch.defaultSlotMinutes;
  if (patch.timezone !== undefined) update.timezone = patch.timezone;
  if (patch.isAcceptingPatients !== undefined) update.is_accepting_patients = patch.isAcceptingPatients;

  const [row] = (await conn('doctor_profiles')
    .where('id', id)
    .whereNull('deleted_at')
    .update(update)
    .returning(DOCTOR_PROFILE_COLUMNS as unknown as string[])) as DoctorProfileRow[];
  return toEntity(row);
}

// Admin-driven verification_status transition (US2, Cases 1 & 3). Exposed here so the admin
// module composes it inside its own transaction via `conn`.
export async function updateVerificationStatus(
  id: number,
  verificationStatus: string,
  conn: Knex = db,
): Promise<DoctorProfile> {
  const [row] = (await conn('doctor_profiles')
    .where('id', id)
    .whereNull('deleted_at')
    .update({verification_status: verificationStatus, updated_at: conn.fn.now()})
    .returning(DOCTOR_PROFILE_COLUMNS as unknown as string[])) as DoctorProfileRow[];
  return toEntity(row);
}

// Cursor-paginated list for the US2 admin applications surface. Filter is index-backed
// (idx_doctor_profiles_verification_status); fixed (created_at DESC, id DESC) keyset ordering.
export async function listDoctorProfiles(
  filter: DoctorProfileFilter,
  page: DoctorProfilePageParams,
  conn: Knex = db,
): Promise<Page<DoctorProfile>> {
  const query = conn('doctor_profiles').select(DOCTOR_PROFILE_COLUMNS).whereNull('deleted_at');

  if (filter.verificationStatus !== undefined) {
    query.where('verification_status', filter.verificationStatus);
  }

  if (page.cursor) {
    const {createdAt, id} = decodeCursor(page.cursor);
    query.whereRaw('(created_at, id) < (?, ?)', [createdAt, id]);
  }

  query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(page.limit + 1);

  const rows = (await query) as DoctorProfileRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    nextCursor = encodeCursor({createdAt: last.createdAt.toISOString(), id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}
