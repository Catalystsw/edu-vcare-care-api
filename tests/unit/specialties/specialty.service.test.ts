import {SpecialtiesService} from '../../../src/app/specialties/service/specialty.service';
import {SpecialtyNotFoundError, SpecialtySlugTakenError} from '../../../src/app/specialties/errors';
import {Specialty} from '../../../src/app/specialties/entity/specialty.entity';
import * as repo from '../../../src/app/specialties/repository/specialty.repository';
import {db} from '../../../src/lib/knex/knex';

// Unit: isolate SpecialtiesService, mock the repository (CLAUDE.md §12 — mocks live only here).
jest.mock('../../../src/app/specialties/repository/specialty.repository');
// Mock the shared knex handle so the self-owned transaction path is exercised without a live DB.
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));

const insertSpecialty = repo.insertSpecialty as jest.MockedFunction<typeof repo.insertSpecialty>;
const findBySlug = repo.findBySlug as jest.MockedFunction<typeof repo.findBySlug>;
const updateByPublicId = repo.updateByPublicId as jest.MockedFunction<typeof repo.updateByPublicId>;
const listSpecialties = repo.listSpecialties as jest.MockedFunction<typeof repo.listSpecialties>;
const findSpecialtiesByDoctorId = repo.findSpecialtiesByDoctorId as jest.MockedFunction<
  typeof repo.findSpecialtiesByDoctorId
>;
const deleteDoctorSpecialties = repo.deleteDoctorSpecialties as jest.MockedFunction<
  typeof repo.deleteDoctorSpecialties
>;
const insertDoctorSpecialties = repo.insertDoctorSpecialties as jest.MockedFunction<
  typeof repo.insertDoctorSpecialties
>;
const transaction = db.transaction as unknown as jest.MockedFunction<() => Promise<unknown>>;

const UUID = '11111111-1111-4111-8111-111111111111';

function specialty(overrides: Partial<Specialty> = {}): Specialty {
  return new Specialty({
    id: 1,
    publicId: UUID,
    name: 'Cardiology',
    slug: 'cardiology',
    description: null,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    ...overrides,
  });
}

describe('SpecialtiesService', () => {
  const service = new SpecialtiesService();
  beforeEach(() => jest.clearAllMocks());

  describe('list (rules 5, 6 — public, allow-listed sort)', () => {
    it('defaults limit=20, sortBy=created_at, sortOrder=desc', async () => {
      listSpecialties.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
      await service.list({});
      expect(listSpecialties).toHaveBeenCalledWith({
        limit: 20,
        cursor: undefined,
        sortBy: 'created_at',
        sortOrder: 'desc',
      });
    });

    it('forwards explicit paging + allow-listed sort', async () => {
      listSpecialties.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
      await service.list({limit: 50, cursor: 'c', sortBy: 'name', sortOrder: 'asc'});
      expect(listSpecialties).toHaveBeenCalledWith({
        limit: 50,
        cursor: 'c',
        sortBy: 'name',
        sortOrder: 'asc',
      });
    });
  });

  describe('create (rule 1 — slug uniqueness)', () => {
    it('inserts a new specialty and defaults an omitted description to null', async () => {
      findBySlug.mockResolvedValue(null);
      const created = specialty();
      insertSpecialty.mockResolvedValue(created);
      await expect(service.create({name: 'Cardiology', slug: 'cardiology'})).resolves.toBe(created);
      expect(insertSpecialty).toHaveBeenCalledWith({
        name: 'Cardiology',
        slug: 'cardiology',
        description: null,
      });
    });

    it('rejects a duplicate slug with 409 SpecialtySlugTaken via the pre-check (no insert)', async () => {
      findBySlug.mockResolvedValue(specialty());
      await expect(service.create({name: 'Cardio', slug: 'cardiology'})).rejects.toBe(
        SpecialtySlugTakenError,
      );
      expect(insertSpecialty).not.toHaveBeenCalled();
    });

    it('maps a concurrent-insert pg 23505 (uq_specialties_slug) to 409 SpecialtySlugTaken', async () => {
      // Pre-check passes but a racing insert already took the slug — the DB is the arbiter.
      findBySlug.mockResolvedValue(null);
      insertSpecialty.mockRejectedValue({code: '23505'});
      await expect(service.create({name: 'Cardio', slug: 'cardiology'})).rejects.toBe(
        SpecialtySlugTakenError,
      );
    });

    it('does NOT swallow an unrelated DB error', async () => {
      findBySlug.mockResolvedValue(null);
      const boom = {code: '08006', message: 'connection failure'};
      insertSpecialty.mockRejectedValue(boom);
      await expect(service.create({name: 'X', slug: 'x'})).rejects.toBe(boom);
    });
  });

  describe('update (rules 2, 7, 8 — immutable slug, external addressing)', () => {
    it('applies a partial patch by public_id and returns the updated entity', async () => {
      const updated = specialty({name: 'Cardiology & Vascular'});
      updateByPublicId.mockResolvedValue(updated);
      await expect(service.update(UUID, {name: 'Cardiology & Vascular'})).resolves.toBe(updated);
      expect(updateByPublicId).toHaveBeenCalledWith(UUID, {name: 'Cardiology & Vascular'});
    });

    it('rejects an empty patch with 400 (at least one field required)', async () => {
      await expect(service.update(UUID, {})).rejects.toMatchObject({
        code: 'ValidationError',
        statusCode: 400,
      });
      expect(updateByPublicId).not.toHaveBeenCalled();
    });

    it('throws 404 SpecialtyNotFound when no row matches the public_id', async () => {
      updateByPublicId.mockResolvedValue(null);
      await expect(service.update(UUID, {name: 'x'})).rejects.toBe(SpecialtyNotFoundError);
    });

    it('rejects a syntactically invalid UUID with 400 before any write (rule 7)', async () => {
      await expect(service.update('not-a-uuid', {name: 'x'})).rejects.toMatchObject({
        code: 'ValidationError',
        statusCode: 400,
      });
      expect(updateByPublicId).not.toHaveBeenCalled();
    });
  });

  describe('resolveBySlug + listByDoctorId (spec §1 — discovery/internal helpers)', () => {
    it('resolveBySlug returns the catalog row (or null) for a slug', async () => {
      const s = specialty();
      findBySlug.mockResolvedValue(s);
      await expect(service.resolveBySlug('cardiology')).resolves.toBe(s);
      findBySlug.mockResolvedValue(null);
      await expect(service.resolveBySlug('unknown')).resolves.toBeNull();
    });

    it('listByDoctorId delegates to the join read helper (composing a passed conn)', async () => {
      const list = [specialty()];
      findSpecialtiesByDoctorId.mockResolvedValue(list);
      const conn = {} as never;
      await expect(service.listByDoctorId(7, conn)).resolves.toBe(list);
      expect(findSpecialtiesByDoctorId).toHaveBeenCalledWith(7, conn);
    });
  });

  describe('setDoctorSpecialties (rule 3 — exactly one primary, DB-enforced invariant)', () => {
    it('marks the explicit primaryId as the single primary; all others false (composed in a passed trx)', async () => {
      const trx = {} as never;
      await service.setDoctorSpecialties(7, [10, 20, 30], 20, trx);
      expect(deleteDoctorSpecialties).toHaveBeenCalledWith(7, trx);
      expect(insertDoctorSpecialties).toHaveBeenCalledWith(
        [
          {doctorId: 7, specialtyId: 10, isPrimary: false},
          {doctorId: 7, specialtyId: 20, isPrimary: true},
          {doctorId: 7, specialtyId: 30, isPrimary: false},
        ],
        trx,
      );
      // The doctor's prior links are cleared BEFORE the new set is inserted (transactional replace).
      expect(deleteDoctorSpecialties.mock.invocationCallOrder[0]).toBeLessThan(
        insertDoctorSpecialties.mock.invocationCallOrder[0],
      );
    });

    it('defaults the first specialty to primary when no primaryId is given', async () => {
      const trx = {} as never;
      await service.setDoctorSpecialties(7, [10, 20], undefined, trx);
      expect(insertDoctorSpecialties).toHaveBeenCalledWith(
        [
          {doctorId: 7, specialtyId: 10, isPrimary: true},
          {doctorId: 7, specialtyId: 20, isPrimary: false},
        ],
        trx,
      );
    });

    it('de-duplicates repeated specialty ids before insert', async () => {
      const trx = {} as never;
      await service.setDoctorSpecialties(7, [10, 10, 20], 10, trx);
      expect(insertDoctorSpecialties).toHaveBeenCalledWith(
        [
          {doctorId: 7, specialtyId: 10, isPrimary: true},
          {doctorId: 7, specialtyId: 20, isPrimary: false},
        ],
        trx,
      );
    });

    it('clears links with an empty set (delete, empty insert) — no primary', async () => {
      const trx = {} as never;
      await service.setDoctorSpecialties(7, [], undefined, trx);
      expect(deleteDoctorSpecialties).toHaveBeenCalledWith(7, trx);
      expect(insertDoctorSpecialties).toHaveBeenCalledWith([], trx);
    });

    it('rejects a primaryId not among the specialtyIds with 400 (no delete/insert)', async () => {
      await expect(
        service.setDoctorSpecialties(7, [10, 20], 99, {} as never),
      ).rejects.toMatchObject({code: 'ValidationError', statusCode: 400});
      expect(deleteDoctorSpecialties).not.toHaveBeenCalled();
      expect(insertDoctorSpecialties).not.toHaveBeenCalled();
    });

    it('opens + commits its OWN transaction when no conn is supplied', async () => {
      const trx = {commit: jest.fn(), rollback: jest.fn()};
      transaction.mockResolvedValue(trx);
      await service.setDoctorSpecialties(7, [10], 10);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(deleteDoctorSpecialties).toHaveBeenCalledWith(7, trx);
      expect(insertDoctorSpecialties).toHaveBeenCalledWith(
        [{doctorId: 7, specialtyId: 10, isPrimary: true}],
        trx,
      );
      expect(trx.commit).toHaveBeenCalledTimes(1);
      expect(trx.rollback).not.toHaveBeenCalled();
    });

    it('rolls back its own transaction and rethrows when the insert fails (e.g. 23505 second primary)', async () => {
      const trx = {commit: jest.fn(), rollback: jest.fn()};
      transaction.mockResolvedValue(trx);
      const dbErr = {code: '23505'};
      insertDoctorSpecialties.mockRejectedValueOnce(dbErr);
      await expect(service.setDoctorSpecialties(7, [10], 10)).rejects.toBe(dbErr);
      expect(trx.rollback).toHaveBeenCalledTimes(1);
      expect(trx.commit).not.toHaveBeenCalled();
    });
  });
});
