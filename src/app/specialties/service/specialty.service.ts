import type {Knex} from 'knex';
import {injectable} from 'tsyringe';
import {AppError} from '../../../lib/error/AppError';
import {db} from '../../../lib/knex/knex';
import {validate as isUuid} from 'uuid';
import type {Specialty} from '../entity/specialty.entity';
import {SpecialtyNotFoundError, SpecialtySlugTakenError} from '../errors';
import {
  deleteDoctorSpecialties,
  findBySlug,
  findByPublicId,
  findSpecialtiesByDoctorId,
  insertDoctorSpecialties,
  insertSpecialty,
  listSpecialties,
  updateByPublicId,
} from '../repository/specialty.repository';
import type {
  DoctorSpecialtyLink,
  Page,
  SpecialtyListQuery,
  SpecialtyPatch,
} from '../types';

const DEFAULT_LIMIT = 20;
const PG_UNIQUE_VIOLATION = '23505';

// Specialties business logic (spec §4). Owns the catalog CRUD + the doctor_specialties write
// path (setDoctorSpecialties) and read helpers other modules depend on. Catalog writes are
// single-row (no transaction, spec §4 rule 8); the join replace is transactional (all-or-nothing).
// Every write routes through here and throws AppError — the DB is the arbiter of uniqueness races.
@injectable()
export class SpecialtiesService {
  // PUBLIC list — the full catalog, cursor-paginated, allow-listed sort (spec §3.1, §4 rule 5/6).
  async list(query: SpecialtyListQuery): Promise<Page<Specialty>> {
    return listSpecialties({
      limit: query.limit ?? DEFAULT_LIMIT,
      cursor: query.cursor,
      sortBy: query.sortBy ?? 'created_at',
      sortOrder: query.sortOrder ?? 'desc',
    });
  }

  // ADMIN create (spec §3.2). A duplicate slug is a 409, not a 500: pre-check gives a friendly
  // message, but the DB (uq_specialties_slug / 23505) is the final arbiter of the concurrent race.
  async create(input: {name: string; slug: string; description?: string}): Promise<Specialty> {
    const existing = await findBySlug(input.slug);
    if (existing) throw SpecialtySlugTakenError;
    try {
      return await insertSpecialty({
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
      });
    } catch (err) {
      if (this.isUniqueViolation(err)) throw SpecialtySlugTakenError;
      throw err;
    }
  }

  // ADMIN update by public_id (spec §3.3). Partial patch; `slug` is never touched (immutable,
  // rule 2 — it is absent from the DTO/patch). 404 if no row matches; empty patch → 400.
  async update(publicId: string, patch: SpecialtyPatch): Promise<Specialty> {
    this.assertUuid(publicId);
    if (patch.name === undefined && patch.description === undefined) {
      throw new AppError('ValidationError', 400, 'At least one field is required');
    }
    const updated = await updateByPublicId(publicId, patch);
    if (!updated) throw SpecialtyNotFoundError;
    return updated;
  }

  // Discovery/internal helper (spec §1): resolve a specialty by its stable slug. Null when
  // unknown — the caller decides how to surface an absent slug.
  async resolveBySlug(slug: string): Promise<Specialty | null> {
    return findBySlug(slug);
  }

  // Read helper (spec §1): the specialties a doctor practices, primary first. Used by discovery
  // and the doctor-profile projection. Composes into a caller trx via `conn`.
  async listByDoctorId(doctorId: number, conn?: Knex): Promise<Specialty[]> {
    return findSpecialtiesByDoctorId(doctorId, conn);
  }

  // The doctor_specialties WRITE path (spec §1, §4 rule 3) — the doctors module calls this while
  // assigning/editing a profile. Full transactional replace: clear the doctor's links, then
  // insert the new set with exactly one primary. "One primary per doctor" is a DB invariant
  // (uq_doctor_specialties_one_primary) — a second primary raises 23505; we never app-check it.
  //
  // When `conn` (a trx) is supplied the caller owns the transaction and this composes into it
  // (so the linkage commits/rolls back atomically with the profile write). Without `conn` it
  // opens and owns its own transaction.
  async setDoctorSpecialties(
    doctorId: number,
    specialtyIds: number[],
    primaryId?: number,
    conn?: Knex,
  ): Promise<void> {
    const ids = [...new Set(specialtyIds)];
    if (primaryId !== undefined && !ids.includes(primaryId)) {
      throw new AppError('ValidationError', 400, 'primaryId must be one of the given specialtyIds');
    }
    // Exactly one primary when the doctor has at least one specialty: an explicit primaryId, else
    // the first id. The DB partial-unique guarantees at most one; this guarantees at least one.
    const primary = ids.length > 0 ? (primaryId ?? ids[0]) : undefined;
    const links: DoctorSpecialtyLink[] = ids.map((specialtyId) => ({
      doctorId,
      specialtyId,
      isPrimary: specialtyId === primary,
    }));

    if (conn) {
      await this.replace(doctorId, links, conn);
      return;
    }
    const trx = await db.transaction();
    try {
      await this.replace(doctorId, links, trx);
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }
  }

  private async replace(doctorId: number, links: DoctorSpecialtyLink[], conn: Knex): Promise<void> {
    await deleteDoctorSpecialties(doctorId, conn);
    await insertDoctorSpecialties(links, conn);
  }

  // A syntactically invalid UUID is a client error (400), NOT a 404 (spec §4 rule 7). The
  // numeric internal id is never accepted from clients.
  private assertUuid(id: string): void {
    if (!isUuid(id)) {
      throw new AppError('ValidationError', 400, 'Invalid specialty id');
    }
  }

  private isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as {code?: string}).code === PG_UNIQUE_VIOLATION;
  }
}
