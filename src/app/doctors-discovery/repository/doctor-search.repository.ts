import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';
import {Specialty} from '../../specialties/entity/specialty.entity';
import {InvalidSortFieldError} from '../errors';
import type {
  DoctorSearchCursor,
  DoctorSearchFilter,
  DoctorSearchPageParams,
  DoctorSortColumn,
  Page,
} from '../types';

// Read-only discovery search over the US1 `doctor_profiles` (+ `doctor_specialties`/`specialties`)
// tables (spec §2, §4). NEVER `SELECT *` (CLAUDE.md §5.4, §16); every filter is index-backed; the
// eligibility predicate is a hard SQL gate applied on EVERY search (spec §4.1). Discovery never
// writes. Row-value keyset pagination — never OFFSET (CLAUDE.md §9).

// Explicit projection (public shape still reads the internal columns; the DTO drops user_id/tz).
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

// The allow-list → fixed physical column identifier (spec §4.3 rule 7). The validated `sortBy`
// NEVER reaches SQL as free text; it is looked up here, so injection is structurally impossible.
const SORT_COLUMN: Record<DoctorSortColumn, string> = {
  created_at: 'created_at',
  consultation_fee: 'consultation_fee',
  years_experience: 'years_experience',
};

interface DoctorProfileRow {
  id: string | number;
  public_id: string;
  user_id: string | number;
  headline: string;
  bio: string | null;
  years_experience: number;
  languages: string[];
  consultation_fee: number;
  currency: string;
  default_slot_minutes: number;
  timezone: string;
  verification_status: string;
  is_accepting_patients: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

interface SpecialtyRow {
  doctor_id: string | number;
  id: string | number;
  public_id: string;
  name: string;
  slug: string;
  description: string | null;
  created_at: Date;
  updated_at: Date;
}

function toDoctor(row: DoctorProfileRow): DoctorProfile {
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

function toSpecialty(row: SpecialtyRow): Specialty {
  return new Specialty({
    id: Number(row.id),
    publicId: row.public_id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function encodeCursor(cursor: DoctorSearchCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): DoctorSearchCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as DoctorSearchCursor).value === 'string' &&
      typeof (parsed as DoctorSearchCursor).id === 'number'
    ) {
      return parsed as DoctorSearchCursor;
    }
  } catch {
    return null;
  }
  return null;
}

// Cursor-paginated search. The eligibility predicate is ALWAYS applied (spec §4.1 rule 1) — an
// ineligible doctor can never leak into a page. Filters compose under it; keyset over
// (sortColumn, id) with a stable id tiebreak, fetching limit+1 for `hasMore`.
export async function searchDoctors(
  filter: DoctorSearchFilter,
  page: DoctorSearchPageParams,
  conn: Knex = db,
): Promise<Page<DoctorProfile>> {
  const column = SORT_COLUMN[page.sortBy];
  if (!column) throw InvalidSortFieldError; // defensive — the service already allow-lists

  const query = conn('doctor_profiles as d')
    .select(DOCTOR_PROFILE_COLUMNS.map((c) => `d.${c}`))
    // Eligibility gate (spec §4.1) — Care-owned columns only; no Identity call participates.
    .where('d.verification_status', 'verified')
    .where('d.is_accepting_patients', true)
    .whereNull('d.deleted_at');

  // specialty slug → resolved numeric id upstream; join doctor_specialties (idx on specialty_id).
  if (filter.specialtyId !== undefined) {
    query
      .join('doctor_specialties as ds', 'ds.doctor_id', 'd.id')
      .where('ds.specialty_id', filter.specialtyId);
  }

  // language — GIN-backed containment (languages @> ARRAY[language]).
  if (filter.language !== undefined) {
    query.whereRaw('d.languages @> ARRAY[?]::text[]', [filter.language]);
  }

  if (filter.minFee !== undefined) query.where('d.consultation_fee', '>=', filter.minFee);
  if (filter.maxFee !== undefined) query.where('d.consultation_fee', '<=', filter.maxFee);

  // Keyset over the eligibility-gated partial indexes (idx_doctor_profiles_discovery_*).
  if (page.cursor) {
    const decoded = decodeCursor(page.cursor);
    if (decoded) {
      const op = page.sortOrder === 'asc' ? '>' : '<';
      const value = column === 'created_at' ? decoded.value : Number(decoded.value);
      query.whereRaw(`(d.${column}, d.id) ${op} (?, ?)`, [value, decoded.id]);
    }
  }

  query.orderBy(`d.${column}`, page.sortOrder).orderBy('d.id', page.sortOrder).limit(page.limit + 1);

  const rows = (await query) as DoctorProfileRow[];
  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toDoctor);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    const rawRow = rows[data.length - 1];
    const value =
      column === 'created_at'
        ? last.createdAt.toISOString()
        : String(rawRow[column as keyof DoctorProfileRow]);
    nextCursor = encodeCursor({value, id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}

// Batched specialties for a whole page — ONE `whereIn(doctor_id, [...])` query (spec §4.2 rule 6,
// no N+1). Grouped in memory by doctor_id, primary specialty first. Explicit projection.
export async function findSpecialtiesForDoctors(
  doctorIds: number[],
  conn: Knex = db,
): Promise<Map<number, Specialty[]>> {
  const grouped = new Map<number, Specialty[]>();
  if (doctorIds.length === 0) return grouped;

  const rows = (await conn('doctor_specialties as ds')
    .join('specialties as s', 's.id', 'ds.specialty_id')
    .whereIn('ds.doctor_id', doctorIds)
    .orderBy('ds.is_primary', 'desc')
    .orderBy('s.name', 'asc')
    .select(
      'ds.doctor_id as doctor_id',
      's.id as id',
      's.public_id as public_id',
      's.name as name',
      's.slug as slug',
      's.description as description',
      's.created_at as created_at',
      's.updated_at as updated_at',
    )) as SpecialtyRow[];

  for (const row of rows) {
    const doctorId = Number(row.doctor_id);
    const list = grouped.get(doctorId) ?? [];
    list.push(toSpecialty(row));
    grouped.set(doctorId, list);
  }
  return grouped;
}
