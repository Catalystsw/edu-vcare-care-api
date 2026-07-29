import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {Specialty} from '../entity/specialty.entity';
import {
  SPECIALTY_SORTABLE,
  type DoctorSpecialtyLink,
  type NewSpecialty,
  type Page,
  type SpecialtyCursor,
  type SpecialtyPageParams,
  type SpecialtyPatch,
  type SpecialtyRow,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16). Qualified so the same list can
// be reused across the join in listByDoctorId (aliased `s.`).
const SPECIALTY_COLUMNS = [
  'id',
  'public_id',
  'name',
  'slug',
  'description',
  'created_at',
  'updated_at',
] as const;

function toEntity(row: SpecialtyRow): Specialty {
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

// Opaque keyset cursor over (sortColumn, id) in the requested order.
function encodeCursor(cursor: SpecialtyCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): SpecialtyCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as SpecialtyCursor).v === 'string' &&
      typeof (parsed as SpecialtyCursor).id === 'number'
    ) {
      return parsed as SpecialtyCursor;
    }
  } catch {
    return null;
  }
  return null;
}

// INSERT one specialty (spec §3.2). Returns the persisted row (with the DB-generated public_id
// / timestamps) mapped to an entity. A duplicate slug trips uq_specialties_slug (pg 23505) —
// the service maps it to 409 SpecialtySlugTaken; this layer does not swallow it.
export async function insertSpecialty(data: NewSpecialty, conn: Knex = db): Promise<Specialty> {
  const [row] = (await conn('specialties')
    .insert({
      name: data.name,
      slug: data.slug,
      description: data.description,
    })
    .returning([...SPECIALTY_COLUMNS])) as SpecialtyRow[];
  return toEntity(row);
}

// Resolve a catalog row by its external public_id (spec §3.3 — PATCH lookup). Unknown → null.
export async function findByPublicId(publicId: string, conn: Knex = db): Promise<Specialty | null> {
  const row = (await conn('specialties')
    .select(SPECIALTY_COLUMNS)
    .where('public_id', publicId)
    .first()) as SpecialtyRow | undefined;
  return row ? toEntity(row) : null;
}

// Resolve a catalog row by its stable slug (discovery `GET /doctors?specialty=<slug>` and the
// friendly pre-check in create). Backed by uq_specialties_slug. Unknown → null.
export async function findBySlug(slug: string, conn: Knex = db): Promise<Specialty | null> {
  const row = (await conn('specialties')
    .select(SPECIALTY_COLUMNS)
    .where('slug', slug)
    .first()) as SpecialtyRow | undefined;
  return row ? toEntity(row) : null;
}

// Partial update by public_id; bumps `updated_at` (spec §3.3, §4 rule 8). `slug` is never in the
// patch (immutable, rule 2). Returns the updated entity, or null if no row matched (→ 404).
export async function updateByPublicId(
  publicId: string,
  patch: SpecialtyPatch,
  conn: Knex = db,
): Promise<Specialty | null> {
  const dbPatch: Record<string, unknown> = {updated_at: conn.fn.now()};
  if (patch.name !== undefined) dbPatch.name = patch.name;
  if (patch.description !== undefined) dbPatch.description = patch.description;

  const [row] = (await conn('specialties')
    .where('public_id', publicId)
    .update(dbPatch)
    .returning([...SPECIALTY_COLUMNS])) as SpecialtyRow[];
  return row ? toEntity(row) : null;
}

// PUBLIC cursor-paginated catalog list (spec §3.1). Fetches limit+1 to compute `hasMore`
// without a COUNT. `sortBy` is validated against SPECIALTY_SORTABLE (never interpolated from
// raw input); the (sortColumn, id) keyset gives a total order. Both sort columns are
// index-backed (idx_specialties_created_at / idx_specialties_name).
export async function listSpecialties(
  page: SpecialtyPageParams,
  conn: Knex = db,
): Promise<Page<Specialty>> {
  // Defensive re-check: the column is only ever one of the allow-listed identifiers.
  const sortColumn = SPECIALTY_SORTABLE.includes(page.sortBy) ? page.sortBy : 'created_at';
  const order: 'asc' | 'desc' = page.sortOrder === 'asc' ? 'asc' : 'desc';

  const query = conn('specialties').select(SPECIALTY_COLUMNS);

  if (page.cursor) {
    const decoded = decodeCursor(page.cursor);
    if (decoded) {
      // Row-value keyset: everything strictly after the cursor in (sortColumn, id) order.
      const op = order === 'asc' ? '>' : '<';
      query.whereRaw(`(${sortColumn}, id) ${op} (?, ?)`, [decoded.v, decoded.id]);
    }
  }

  query.orderBy(sortColumn, order).orderBy('id', order).limit(page.limit + 1);

  const rows = (await query) as SpecialtyRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    const v = sortColumn === 'created_at' ? last.createdAt.toISOString() : last.name;
    nextCursor = encodeCursor({v, id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}

// ---- doctor_specialties join helpers (read + write path owned here, spec §1) ----

// All specialties a doctor practices (discovery / internal read helper, spec §1). Index-backed
// on idx_doctor_specialties_doctor_id; primary specialty first, then alphabetical. JOIN (never
// N+1). Columns are aliased `s.` — pg returns the bare column names SpecialtyRow expects.
export async function findSpecialtiesByDoctorId(
  doctorId: number,
  conn: Knex = db,
): Promise<Specialty[]> {
  const rows = (await conn('doctor_specialties as ds')
    .join('specialties as s', 's.id', 'ds.specialty_id')
    .where('ds.doctor_id', doctorId)
    .orderBy('ds.is_primary', 'desc')
    .orderBy('s.name', 'asc')
    .select(SPECIALTY_COLUMNS.map((c) => `s.${c}`))) as SpecialtyRow[];
  return rows.map(toEntity);
}

// Remove all of a doctor's specialty links (the delete half of the transactional replace, spec
// §1). Composes into a caller-supplied trx via `conn`.
export async function deleteDoctorSpecialties(doctorId: number, conn: Knex = db): Promise<void> {
  await conn('doctor_specialties').where('doctor_id', doctorId).del();
}

// Bulk-insert a doctor's specialty links (the insert half of the replace). `is_primary` is set
// explicitly per row; a second primary trips uq_doctor_specialties_one_primary (pg 23505),
// surfaced by the caller. No-op on an empty list.
export async function insertDoctorSpecialties(
  links: DoctorSpecialtyLink[],
  conn: Knex = db,
): Promise<void> {
  if (links.length === 0) return;
  await conn('doctor_specialties').insert(
    links.map((l) => ({
      doctor_id: l.doctorId,
      specialty_id: l.specialtyId,
      is_primary: l.isPrimary,
    })),
  );
}
