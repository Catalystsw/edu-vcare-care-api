import {
  findLiveByPublicId,
  findPublishedByPublicId,
  insertHelpArticle,
  listPublished,
  softDeleteByPublicId,
  updateByPublicId,
} from '../../../src/app/help/repository/help-article.repository';
import {Audience} from '../../../src/app/help/enums';
import type {HelpArticleRow} from '../../../src/app/help/types';

// Unit: exercise the repository against a chainable Knex stub (no live DB). Asserts the query
// is built with parameter-bound, index-backed predicates, published/live scoping, an explicit
// column projection (never SELECT *), and soft-delete via UPDATE (never a hard DELETE).

const EXPECTED_COLUMNS = [
  'id',
  'public_id',
  'title',
  'body',
  'category',
  'audience',
  'is_published',
  'created_at',
  'updated_at',
];

const UUID = '11111111-1111-4111-8111-111111111111';

interface Calls {
  table: unknown;
  select: unknown;
  where: unknown[][];
  whereNull: unknown[];
  whereRaw: unknown[][];
  orderBy: unknown[][];
  limit: number | undefined;
  first: boolean;
  insert: unknown;
  update: unknown;
  returning: unknown;
}

function makeStub(opts: {rows?: HelpArticleRow[]; first?: HelpArticleRow; updateCount?: number} = {}) {
  const calls: Calls = {
    table: undefined,
    select: undefined,
    where: [],
    whereNull: [],
    whereRaw: [],
    orderBy: [],
    limit: undefined,
    first: false,
    insert: undefined,
    update: undefined,
    returning: undefined,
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
      // The result is BOTH awaitable-to-count (soft-delete path) AND chainable via
      // .returning() (update path) — matching Knex's real dual behavior.
      return {
        returning(cols: unknown) {
          calls.returning = cols;
          return Promise.resolve(opts.rows ?? []);
        },
        then(resolve: (v: number) => unknown) {
          return Promise.resolve(opts.updateCount ?? 0).then(resolve);
        },
      };
    },
    returning(cols: unknown) {
      calls.returning = cols;
      return Promise.resolve(opts.rows ?? []);
    },
    then(resolve: (v: HelpArticleRow[]) => unknown) {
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

function row(overrides: Partial<HelpArticleRow> = {}): HelpArticleRow {
  return {
    id: '1',
    public_id: UUID,
    title: 'Booking',
    body: 'body',
    category: 'appointments',
    audience: 'patient',
    is_published: true,
    created_at: new Date('2026-07-28T10:00:00Z'),
    updated_at: new Date('2026-07-28T10:00:00Z'),
    ...overrides,
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('help-article.repository', () => {
  describe('insertHelpArticle', () => {
    it('inserts snake_case columns and projects explicit columns on returning (never SELECT *)', async () => {
      const {conn, calls} = makeStub({rows: [row()]});
      await insertHelpArticle(
        {title: 't', body: 'b', category: 'c', audience: Audience.DOCTOR, isPublished: false},
        conn as any,
      );
      expect(calls.table).toBe('help_articles');
      expect(calls.insert).toEqual({
        title: 't',
        body: 'b',
        category: 'c',
        audience: 'doctor',
        is_published: false,
      });
      expect(calls.returning).toEqual(EXPECTED_COLUMNS);
      expect(calls.returning).not.toContain('*');
    });

    it('maps the returned row to an entity (bigint id → number, public_id → publicId)', async () => {
      const {conn} = makeStub({rows: [row({id: '7'})]});
      const entity = await insertHelpArticle(
        {title: 't', body: 'b', category: 'c', audience: Audience.PATIENT, isPublished: true},
        conn as any,
      );
      expect(entity).toMatchObject({id: 7, publicId: UUID, audience: 'patient', isPublished: true});
    });
  });

  describe('findPublishedByPublicId (public read — rule 1)', () => {
    it('scopes to public_id + is_published=true + deleted_at IS NULL with explicit columns', async () => {
      const {conn, calls} = makeStub({first: row()});
      await findPublishedByPublicId(UUID, conn as any);
      expect(calls.select).toEqual(EXPECTED_COLUMNS);
      expect(calls.where).toEqual([
        ['public_id', UUID],
        ['is_published', true],
      ]);
      expect(calls.whereNull).toEqual(['deleted_at']);
      expect(calls.first).toBe(true);
    });

    it('returns null when no published/live row exists', async () => {
      const {conn} = makeStub({first: undefined});
      await expect(findPublishedByPublicId(UUID, conn as any)).resolves.toBeNull();
    });
  });

  describe('findLiveByPublicId (admin resolution — includes drafts)', () => {
    it('scopes to public_id + deleted_at IS NULL WITHOUT an is_published filter', async () => {
      const {conn, calls} = makeStub({first: row({is_published: false})});
      const entity = await findLiveByPublicId(UUID, conn as any);
      expect(calls.where).toEqual([['public_id', UUID]]);
      expect(calls.whereNull).toEqual(['deleted_at']);
      expect(entity).toMatchObject({isPublished: false});
    });
  });

  describe('updateByPublicId (rule 4)', () => {
    it('bumps updated_at, writes only defined patch fields, scopes to live rows, returns columns', async () => {
      const {conn, calls} = makeStub({rows: [row({is_published: false})]});
      const entity = await updateByPublicId(UUID, {isPublished: false, title: 'New'}, conn as any);
      expect(calls.update).toEqual({updated_at: 'NOW()', title: 'New', is_published: false});
      expect(calls.where).toEqual([['public_id', UUID]]);
      expect(calls.whereNull).toEqual(['deleted_at']);
      expect(calls.returning).toEqual(EXPECTED_COLUMNS);
      expect(entity).toMatchObject({isPublished: false});
    });

    it('returns null when no live row matched', async () => {
      const {conn} = makeStub({rows: []});
      await expect(updateByPublicId(UUID, {title: 'x'}, conn as any)).resolves.toBeNull();
    });
  });

  describe('softDeleteByPublicId (rule 8 — soft-delete only)', () => {
    it('sets deleted_at via UPDATE on a live row (never a hard DELETE) and returns true when affected', async () => {
      const {conn, calls} = makeStub({updateCount: 1});
      await expect(softDeleteByPublicId(UUID, conn as any)).resolves.toBe(true);
      expect(calls.update).toEqual({deleted_at: 'NOW()'});
      expect(calls.where).toEqual([['public_id', UUID]]);
      expect(calls.whereNull).toEqual(['deleted_at']);
    });

    it('returns false when no live row matched (already deleted / unknown)', async () => {
      const {conn} = makeStub({updateCount: 0});
      await expect(softDeleteByPublicId(UUID, conn as any)).resolves.toBe(false);
    });
  });

  describe('listPublished (rules 1, 5, 6)', () => {
    it('scopes to published/live, projects explicit columns, applies audience/category equality', async () => {
      const {conn, calls} = makeStub({rows: []});
      await listPublished(
        {audience: Audience.PATIENT, category: 'billing'},
        {limit: 20, sortBy: 'created_at', sortOrder: 'desc'},
        conn as any,
      );
      expect(calls.select).toEqual(EXPECTED_COLUMNS);
      expect(calls.where).toEqual([
        ['is_published', true],
        ['audience', 'patient'],
        ['category', 'billing'],
      ]);
      expect(calls.whereNull).toEqual(['deleted_at']);
    });

    it('orders by the requested allow-listed column then id, and fetches limit+1', async () => {
      const {conn, calls} = makeStub({rows: []});
      await listPublished({}, {limit: 20, sortBy: 'title', sortOrder: 'asc'}, conn as any);
      expect(calls.orderBy).toEqual([
        ['title', 'asc'],
        ['id', 'asc'],
      ]);
      expect(calls.limit).toBe(21);
    });

    it('computes hasMore + a nextCursor from limit+1 rows and maps to entities', async () => {
      const rows = [row({id: '3'}), row({id: '2'}), row({id: '1'})]; // limit 2 → 3 fetched
      const {conn} = makeStub({rows});
      const page = await listPublished({}, {limit: 2, sortBy: 'created_at', sortOrder: 'desc'}, conn as any);
      expect(page.data).toHaveLength(2);
      expect(page.meta.hasMore).toBe(true);
      expect(page.meta.count).toBe(2);
      expect(page.meta.nextCursor).toEqual(expect.any(String));
      expect(page.data[0]).toMatchObject({id: 3, publicId: UUID});
    });

    it('returns hasMore=false and a null cursor when the page is not full', async () => {
      const {conn} = makeStub({rows: [row()]});
      const page = await listPublished({}, {limit: 20, sortBy: 'created_at', sortOrder: 'desc'}, conn as any);
      expect(page.meta.hasMore).toBe(false);
      expect(page.meta.nextCursor).toBeNull();
    });

    it('adds a parameter-bound keyset predicate when a valid cursor is supplied', async () => {
      const seeded = makeStub({rows: [row({id: '3'}), row({id: '2'})]});
      const first = await listPublished(
        {},
        {limit: 1, sortBy: 'created_at', sortOrder: 'desc'},
        seeded.conn as any,
      );
      const cursor = first.meta.nextCursor as string;
      expect(cursor).toEqual(expect.any(String));

      const next = makeStub({rows: []});
      await listPublished({}, {limit: 1, cursor, sortBy: 'created_at', sortOrder: 'desc'}, next.conn as any);
      expect(next.calls.whereRaw).toHaveLength(1);
      expect(next.calls.whereRaw[0][0]).toBe('(created_at, id) < (?, ?)');
      expect((next.calls.whereRaw[0][1] as unknown[])).toHaveLength(2);
    });
  });
});
