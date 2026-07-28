import {insertAuditLog, queryAuditLogs} from '../../../src/app/audit/repository/audit-log.repository';
import {AuditAction, AuditEntityType} from '../../../src/app/audit/enums';
import type {AuditEntry, AuditLogRow} from '../../../src/app/audit/types';

// Unit: exercise the repository against a chainable Knex stub (no live DB). Asserts the query
// is built with parameter-bound, index-backed filters, the fixed ordering, and an explicit
// column projection (never SELECT *).

type WhereCall = unknown[];

function makeQueryStub(rows: AuditLogRow[]) {
  const calls = {
    table: undefined as unknown,
    select: undefined as unknown,
    where: [] as WhereCall[],
    whereRaw: [] as WhereCall[],
    orderBy: [] as WhereCall[],
    limit: undefined as number | undefined,
    insert: undefined as unknown,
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
      return Promise.resolve([1]);
    },
    // Make the builder awaitable (resolves to the SELECT rows).
    then(resolve: (v: AuditLogRow[]) => unknown) {
      return Promise.resolve(rows).then(resolve);
    },
  };

  const conn = jest.fn((table: string) => {
    calls.table = table;
    return qb;
  });

  return {conn, calls};
}

const entry: AuditEntry = {
  actorUserId: 55,
  action: AuditAction.RecordCreate,
  entityType: AuditEntityType.MedicalRecord,
  entityId: 800,
  metadata: {recordId: 800},
};

function row(id: number): AuditLogRow {
  return {
    id: String(id),
    actor_user_id: '55',
    action: 'record.read',
    entity_type: 'medical_record',
    entity_id: '800',
    metadata: {consultationId: 42},
    created_at: new Date('2026-07-28T10:00:00Z'),
  };
}

describe('audit-log.repository', () => {
  describe('insertAuditLog', () => {
    it('inserts snake_case columns and serializes metadata to JSON on the audit_logs table', async () => {
      const {conn, calls} = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await insertAuditLog(entry, conn as any);
      expect(calls.table).toBe('audit_logs');
      expect(calls.insert).toEqual({
        actor_user_id: 55,
        action: 'record.create',
        entity_type: 'medical_record',
        entity_id: 800,
        metadata: JSON.stringify({recordId: 800}),
      });
    });

    it('defaults metadata to an empty object when omitted', async () => {
      const {conn, calls} = makeQueryStub([]);
      const minimal: AuditEntry = {
        actorUserId: 1,
        action: AuditAction.DoctorApprove,
        entityType: AuditEntityType.DoctorProfile,
        entityId: null,
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await insertAuditLog(minimal, conn as any);
      expect(calls.insert).toMatchObject({entity_id: null, metadata: JSON.stringify({})});
    });
  });

  describe('queryAuditLogs', () => {
    it('projects explicit columns (never SELECT *)', async () => {
      const {conn, calls} = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await queryAuditLogs({}, {limit: 20}, conn as any);
      expect(calls.select).toEqual([
        'id',
        'actor_user_id',
        'action',
        'entity_type',
        'entity_id',
        'metadata',
        'created_at',
      ]);
      expect(calls.select).not.toContain('*');
    });

    it('applies each filter as a bound WHERE (index-backed: entity_type+entity_id, actor_user_id, action)', async () => {
      const {conn, calls} = makeQueryStub([]);
      await queryAuditLogs(
        {entityType: 'medical_record', entityId: 800, actorUserId: 55, action: 'record.read'},
        {limit: 20},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        conn as any,
      );
      expect(calls.where).toEqual([
        ['entity_type', 'medical_record'],
        ['entity_id', 800],
        ['actor_user_id', 55],
        ['action', 'record.read'],
      ]);
    });

    it('orders by the fixed (created_at DESC, id DESC) and fetches limit+1', async () => {
      const {conn, calls} = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await queryAuditLogs({}, {limit: 20}, conn as any);
      expect(calls.orderBy).toEqual([
        ['created_at', 'desc'],
        ['id', 'desc'],
      ]);
      expect(calls.limit).toBe(21);
    });

    it('computes hasMore + nextCursor from limit+1 rows and maps to entities', async () => {
      const rows = [row(3), row(2), row(1)]; // limit 2 → 3 rows fetched
      const {conn} = makeQueryStub(rows);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = await queryAuditLogs({}, {limit: 2}, conn as any);
      expect(page.data).toHaveLength(2);
      expect(page.meta.hasMore).toBe(true);
      expect(page.meta.count).toBe(2);
      expect(page.meta.nextCursor).toEqual(expect.any(String));
      // bigints narrowed to numbers.
      expect(page.data[0]).toMatchObject({id: 3, actorUserId: 55, entityId: 800});
    });

    it('returns hasMore=false and a null cursor when the page is not full', async () => {
      const {conn} = makeQueryStub([row(1)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = await queryAuditLogs({}, {limit: 20}, conn as any);
      expect(page.meta.hasMore).toBe(false);
      expect(page.meta.nextCursor).toBeNull();
    });

    it('applies a bound keyset predicate when a valid cursor is supplied', async () => {
      // First page produces a real opaque cursor (hasMore=true).
      const seeded = makeQueryStub([row(3), row(2)]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const first = await queryAuditLogs({}, {limit: 1}, seeded.conn as any);
      const cursor = first.meta.nextCursor as string;
      expect(cursor).toEqual(expect.any(String));

      // Second page: assert the keyset predicate is added as a parameter-bound whereRaw.
      const next = makeQueryStub([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await queryAuditLogs({}, {limit: 1, cursor}, next.conn as any);
      expect(next.calls.whereRaw).toHaveLength(1);
      expect(next.calls.whereRaw[0][0]).toBe('(created_at, id) < (?, ?)');
      expect(next.calls.whereRaw[0][1]).toHaveLength(2);
    });

    it('rejects a malformed cursor with a BadRequest', async () => {
      const {conn} = makeQueryStub([]);
      await expect(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        queryAuditLogs({}, {limit: 20, cursor: 'not-base64-json'}, conn as any),
      ).rejects.toMatchObject({code: 'BadRequest', statusCode: 400});
    });
  });
});
