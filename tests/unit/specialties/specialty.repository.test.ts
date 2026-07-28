import {
  deleteDoctorSpecialties,
  findBySlug,
  findByPublicId,
  findSpecialtiesByDoctorId,
  insertDoctorSpecialties,
  insertSpecialty,
  listSpecialties,
  updateByPublicId,
} from '../../../src/app/specialties/repository/specialty.repository';
import type {SpecialtyRow} from '../../../src/app/specialties/types';

// Unit: exercise the repository against a chainable Knex stub (no live DB). Asserts explicit
// column projection (never SELECT *), parameter-bound predicates, a bumped updated_at on PATCH
// (with NO slug — immutable), the (sortColumn,id) keyset, and the doctor_specialties join helpers.

const EXPECTED_COLUMNS = [
  'id',
  'public_id',
  'name',
  'slug',
  'description',
  'created_at',
  'updated_at',
];

const UUID = '11111111-1111-4111-8111-111111111111';

interface Calls {
  table: unknown;
  select: unknown;
  where: unknown[][];
  whereRaw: unknown[][];
  join: unknown[][];
  orderBy: unknown[][];
  limit: number | undefined;
  first: boolean;
  insert: unknown;
  update: unknown;
  returning: unknown;
  del: boolean;
}

function makeStub(opts: {rows?: SpecialtyRow[]; first?: SpecialtyRow; delCount?: number} = {}) {
  const calls: Calls = {
    table: undefined,
    select: undefined,
    where: [],
    whereRaw: [],
    join: [],
    orderBy: [],
    limit: undefined,
    first: false,
    insert: undefined,
    update: undefined,
    returning: undefined,
    del: false,
  };

  const rows = opts.rows ?? [];

  const qb: Record<string, unknown> = {
    select(cols: unknown) {
      calls.select = cols;
      return qb;
    },
    where(...args: unknown[]) {
      calls.where.push(args);
      return qb;
    },
    whereRaw(...args: unknown[]) {
      calls.whereRaw.push(args);
      return qb;
    },
    join(...args: unknown[]) {
      calls.join.push(args);
      return qb;
    },
    orderBy(...args: unknown[]) {
      calls.orderBy.push(args);
      return qb;
    },
    limit(n: number) {
      calls.limit = n;
      return qb;
    },
    first() {
      calls.first = true;
      return Promise.resolve(opts.first);
    },
    insert(values: unknown) {
      calls.insert = values;
      return qb;
    },
    update(values: unknown) {
      calls.update = values;
      return {
        returning(cols: unknown) {
          calls.returning = cols;
          return Promise.resolve(opts.rows ?? []);
        },
      };
    },
    del() {
      calls.del = true;
      return Promise.resolve(opts.delCount ?? 0);
    },
    returning(cols: unknown) {
      calls.returning = cols;
      return Promise.resolve(opts.rows ?? []);
    },
    then(resolve: (v: SpecialtyRow[]) => unknown) {
      return Promise.resolve(rows).then(resolve);
    },
  };

  const conn = Object.assign(
    jest.fn((table: string) => {
      calls.table = table;
      return qb;
    }),
    {fn: {now: () => 'NOW()'}},
  );

  return {conn, calls};
}

function row(overrides: Partial<SpecialtyRow> = {}): SpecialtyRow {
  return {
    id: '1',
    public_id: UUID,
    name: 'Cardiology',
    slug: 'cardiology',
    description: null,
    created_at: new Date('2026-07-28T10:00:00Z'),
    updated_at: new Date('2026-07-28T10:00:00Z'),
    ...overrides,
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('specialty.repository — catalog', () => {
  describe('insertSpecialty', () => {
    it('inserts snake_case columns and projects explicit columns on returning (never SELECT *)', async () => {
      const {conn, calls} = makeStub({rows: [row()]});
      await insertSpecialty({name: 'Cardiology', slug: 'cardiology', description: null}, conn as any);
      expect(calls.table).toBe('specialties');
      expect(calls.insert).toEqual({name: 'Cardiology', slug: 'cardiology', description: null});
      expect(calls.returning).toEqual(EXPECTED_COLUMNS);
      expect(calls.returning).not.toContain('*');
    });

    it('maps the returned row to an entity (bigint id → number, public_id → publicId)', async () => {
      const {conn} = makeStub({rows: [row({id: '7'})]});
      const entity = await insertSpecialty(
        {name: 'Cardiology', slug: 'cardiology', description: null},
        conn as any,
      );
      expect(entity).toMatchObject({id: 7, publicId: UUID, slug: 'cardiology'});
    });
  });

  describe('findByPublicId / findBySlug', () => {
    it('findByPublicId scopes to public_id with explicit columns', async () => {
      const {conn, calls} = makeStub({first: row()});
      await findByPublicId(UUID, conn as any);
      expect(calls.select).toEqual(EXPECTED_COLUMNS);
      expect(calls.where).toEqual([['public_id', UUID]]);
      expect(calls.first).toBe(true);
    });

    it('findBySlug scopes to slug and returns null when absent', async () => {
      const {conn, calls} = makeStub({first: undefined});
      await expect(findBySlug('cardiology', conn as any)).resolves.toBeNull();
      expect(calls.where).toEqual([['slug', 'cardiology']]);
    });
  });

  describe('updateByPublicId (rules 2, 8 — bump updated_at, NO slug)', () => {
    it('bumps updated_at, writes only defined patch fields, scopes to public_id, projects columns', async () => {
      const {conn, calls} = makeStub({rows: [row({name: 'New'})]});
      const entity = await updateByPublicId(UUID, {name: 'New'}, conn as any);
      expect(calls.update).toEqual({updated_at: 'NOW()', name: 'New'});
      expect((calls.update as Record<string, unknown>).slug).toBeUndefined();
      expect(calls.where).toEqual([['public_id', UUID]]);
      expect(calls.returning).toEqual(EXPECTED_COLUMNS);
      expect(entity).toMatchObject({name: 'New'});
    });

    it('returns null when no row matched', async () => {
      const {conn} = makeStub({rows: []});
      await expect(updateByPublicId(UUID, {name: 'x'}, conn as any)).resolves.toBeNull();
    });
  });

  describe('listSpecialties (rules 5, 6 — cursor pagination, allow-listed sort)', () => {
    it('projects explicit columns, orders by the allow-listed column then id, and fetches limit+1', async () => {
      const {conn, calls} = makeStub({rows: []});
      await listSpecialties({limit: 20, sortBy: 'name', sortOrder: 'asc'}, conn as any);
      expect(calls.select).toEqual(EXPECTED_COLUMNS);
      expect(calls.orderBy).toEqual([
        ['name', 'asc'],
        ['id', 'asc'],
      ]);
      expect(calls.limit).toBe(21);
    });

    it('computes hasMore + a nextCursor from limit+1 rows and maps to entities', async () => {
      const rows = [row({id: '3'}), row({id: '2'}), row({id: '1'})]; // limit 2 → 3 fetched
      const {conn} = makeStub({rows});
      const page = await listSpecialties({limit: 2, sortBy: 'created_at', sortOrder: 'desc'}, conn as any);
      expect(page.data).toHaveLength(2);
      expect(page.meta.hasMore).toBe(true);
      expect(page.meta.count).toBe(2);
      expect(page.meta.nextCursor).toEqual(expect.any(String));
      expect(page.data[0]).toMatchObject({id: 3, publicId: UUID});
    });

    it('returns hasMore=false and a null cursor when the page is not full', async () => {
      const {conn} = makeStub({rows: [row()]});
      const page = await listSpecialties({limit: 20, sortBy: 'created_at', sortOrder: 'desc'}, conn as any);
      expect(page.meta.hasMore).toBe(false);
      expect(page.meta.nextCursor).toBeNull();
    });

    it('adds a parameter-bound keyset predicate when a valid cursor is supplied', async () => {
      const seeded = makeStub({rows: [row({id: '3'}), row({id: '2'})]});
      const first = await listSpecialties({limit: 1, sortBy: 'name', sortOrder: 'asc'}, seeded.conn as any);
      const cursor = first.meta.nextCursor as string;
      expect(cursor).toEqual(expect.any(String));

      const next = makeStub({rows: []});
      await listSpecialties({limit: 1, cursor, sortBy: 'name', sortOrder: 'asc'}, next.conn as any);
      expect(next.calls.whereRaw).toHaveLength(1);
      expect(next.calls.whereRaw[0][0]).toBe('(name, id) > (?, ?)');
      expect(next.calls.whereRaw[0][1] as unknown[]).toHaveLength(2);
    });

    it('ignores a malformed cursor (no keyset predicate added)', async () => {
      const {conn, calls} = makeStub({rows: []});
      await listSpecialties(
        {limit: 20, cursor: 'not-base64-json', sortBy: 'created_at', sortOrder: 'desc'},
        conn as any,
      );
      expect(calls.whereRaw).toHaveLength(0);
    });
  });
});

describe('specialty.repository — doctor_specialties join helpers', () => {
  describe('findSpecialtiesByDoctorId (spec §1 — JOIN, never N+1)', () => {
    it('joins specialties, scopes to the doctor, orders primary-first then name, projects aliased columns', async () => {
      const {conn, calls} = makeStub({rows: [row()]});
      const list = await findSpecialtiesByDoctorId(7, conn as any);
      expect(calls.table).toBe('doctor_specialties as ds');
      expect(calls.join).toEqual([['specialties as s', 's.id', 'ds.specialty_id']]);
      expect(calls.where).toEqual([['ds.doctor_id', 7]]);
      expect(calls.orderBy).toEqual([
        ['ds.is_primary', 'desc'],
        ['s.name', 'asc'],
      ]);
      expect(calls.select).toEqual(EXPECTED_COLUMNS.map((c) => `s.${c}`));
      expect(list[0]).toMatchObject({id: 1, publicId: UUID});
    });
  });

  describe('deleteDoctorSpecialties', () => {
    it('deletes all of a doctor’s links (the delete half of the replace)', async () => {
      const {conn, calls} = makeStub({delCount: 2});
      await deleteDoctorSpecialties(7, conn as any);
      expect(calls.table).toBe('doctor_specialties');
      expect(calls.where).toEqual([['doctor_id', 7]]);
      expect(calls.del).toBe(true);
    });
  });

  describe('insertDoctorSpecialties', () => {
    it('bulk-inserts snake_case link rows with explicit is_primary flags', async () => {
      const {conn, calls} = makeStub({rows: []});
      await insertDoctorSpecialties(
        [
          {doctorId: 7, specialtyId: 10, isPrimary: true},
          {doctorId: 7, specialtyId: 20, isPrimary: false},
        ],
        conn as any,
      );
      expect(calls.table).toBe('doctor_specialties');
      expect(calls.insert).toEqual([
        {doctor_id: 7, specialty_id: 10, is_primary: true},
        {doctor_id: 7, specialty_id: 20, is_primary: false},
      ]);
    });

    it('is a no-op on an empty link list (no table access)', async () => {
      const {conn, calls} = makeStub({rows: []});
      await insertDoctorSpecialties([], conn as any);
      expect(calls.table).toBeUndefined();
      expect(calls.insert).toBeUndefined();
    });
  });
});
