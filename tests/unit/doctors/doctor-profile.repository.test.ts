import {
  findByUserId,
  insertDoctorProfile,
  listDoctorProfiles,
} from '../../../src/app/doctors/repository/doctor-profile.repository';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import type {CreateDoctorProfileInput, DoctorProfileRow} from '../../../src/app/doctors/types';

// Unit: exercise the repository against a chainable Knex stub (no live DB). Asserts an explicit
// column projection (never SELECT *), parameter-bound index-backed filters, soft-delete scoping,
// the fixed keyset ordering, and bigint→number narrowing.

function makeQueryStub(rows: DoctorProfileRow[]) {
  const calls = {
    table: undefined as unknown,
    select: undefined as unknown,
    where: [] as unknown[][],
    whereNull: [] as unknown[],
    whereRaw: [] as unknown[][],
    orderBy: [] as unknown[][],
    limit: undefined as number | undefined,
    insert: undefined as unknown,
    returning: undefined as unknown,
    first: false,
  };

  const qb: Record<string, unknown> = {
    select(cols: unknown) {
      calls.select = cols;
      return qb;
    },
    where(...args: unknown[]) {
      calls.where.push(args);
      return qb;
    },
    whereNull(col: unknown) {
      calls.whereNull.push(col);
      return qb;
    },
    whereRaw(...args: unknown[]) {
      calls.whereRaw.push(args);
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
    insert(values: unknown) {
      calls.insert = values;
      return qb;
    },
    returning(cols: unknown) {
      calls.returning = cols;
      return Promise.resolve(rows);
    },
    first() {
      calls.first = true;
      return Promise.resolve(rows[0]);
    },
    then(resolve: (v: DoctorProfileRow[]) => unknown) {
      return Promise.resolve(rows).then(resolve);
    },
  };

  const conn = jest.fn((table: string) => {
    calls.table = table;
    return qb;
  });

  return {conn, calls};
}

function row(id: number, overrides: Partial<DoctorProfileRow> = {}): DoctorProfileRow {
  return {
    id: String(id),
    public_id: `doc-public-${id}`,
    user_id: '55',
    headline: 'Cardiologist',
    bio: null,
    years_experience: 8,
    languages: ['en'],
    consultation_fee: 5000,
    currency: 'USD',
    default_slot_minutes: 30,
    timezone: 'Europe/London',
    verification_status: 'pending',
    is_accepting_patients: false,
    created_at: new Date('2026-07-28T10:00:00Z'),
    updated_at: new Date('2026-07-28T10:00:00Z'),
    deleted_at: null,
    ...overrides,
  };
}

const EXPECTED_COLUMNS = [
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
];

const input: CreateDoctorProfileInput = {
  userId: 55,
  headline: 'Cardiologist',
  bio: null,
  yearsExperience: 8,
  languages: ['en'],
  consultationFee: 5000,
  currency: 'USD',
  defaultSlotMinutes: 30,
  timezone: 'Europe/London',
  verificationStatus: VerificationStatus.Pending,
  isAcceptingPatients: false,
};

describe('doctor-profile.repository', () => {
  describe('insertDoctorProfile', () => {
    it('inserts snake_case columns and returns the created entity (bigint→number)', async () => {
      const {conn, calls} = makeQueryStub([row(10)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entity = await insertDoctorProfile(input, conn as any);
      expect(calls.table).toBe('doctor_profiles');
      expect(calls.insert).toMatchObject({
        user_id: 55,
        headline: 'Cardiologist',
        verification_status: 'pending',
        is_accepting_patients: false,
        consultation_fee: 5000,
      });
      expect(calls.returning).toEqual(EXPECTED_COLUMNS);
      expect(entity.id).toBe(10);
      expect(entity.userId).toBe(55);
      expect(typeof entity.id).toBe('number');
    });
  });

  describe('findByUserId', () => {
    it('projects explicit columns, filters user_id, and excludes soft-deleted rows', async () => {
      const {conn, calls} = makeQueryStub([row(10)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entity = await findByUserId(55, conn as any);
      expect(calls.select).toEqual(EXPECTED_COLUMNS);
      expect(calls.select).not.toContain('*');
      expect(calls.where).toContainEqual(['user_id', 55]);
      expect(calls.whereNull).toContain('deleted_at');
      expect(calls.first).toBe(true);
      expect(entity?.id).toBe(10);
    });

    it('returns null when no active profile exists', async () => {
      const {conn} = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await expect(findByUserId(55, conn as any)).resolves.toBeNull();
    });
  });

  describe('listDoctorProfiles', () => {
    it('applies the verification_status filter, fixed ordering, and fetches limit+1', async () => {
      const {conn, calls} = makeQueryStub([]);
      await listDoctorProfiles(
        {verificationStatus: VerificationStatus.Pending},
        {limit: 20},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        conn as any,
      );
      expect(calls.whereNull).toContain('deleted_at');
      expect(calls.where).toContainEqual(['verification_status', 'pending']);
      expect(calls.orderBy).toEqual([
        ['created_at', 'desc'],
        ['id', 'desc'],
      ]);
      expect(calls.limit).toBe(21);
    });

    it('computes hasMore + nextCursor from limit+1 rows', async () => {
      const {conn} = makeQueryStub([row(3), row(2), row(1)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = await listDoctorProfiles({}, {limit: 2}, conn as any);
      expect(page.data).toHaveLength(2);
      expect(page.meta.hasMore).toBe(true);
      expect(page.meta.count).toBe(2);
      expect(page.meta.nextCursor).toEqual(expect.any(String));
    });

    it('applies a bound keyset predicate for a valid cursor and rejects a malformed one', async () => {
      const seeded = makeQueryStub([row(3), row(2)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const first = await listDoctorProfiles({}, {limit: 1}, seeded.conn as any);
      const cursor = first.meta.nextCursor as string;

      const next = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await listDoctorProfiles({}, {limit: 1, cursor}, next.conn as any);
      expect(next.calls.whereRaw[0][0]).toBe('(created_at, id) < (?, ?)');

      const bad = makeQueryStub([]);
      await expect(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        listDoctorProfiles({}, {limit: 1, cursor: 'not-json'}, bad.conn as any),
      ).rejects.toMatchObject({code: 'BadRequest', statusCode: 400});
    });
  });
});
