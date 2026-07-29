import type {Knex} from 'knex';
import {AuditService} from '../../../src/app/audit/service/audit.service';
import {AuditWriteFailedError} from '../../../src/app/audit/errors';
import {AuditAction, AuditEntityType} from '../../../src/app/audit/enums';
import type {AuditEntry} from '../../../src/app/audit/types';
import {AuditLog} from '../../../src/app/audit/entity/audit-log.entity';
import * as repo from '../../../src/app/audit/repository/audit-log.repository';
import {Logger} from '../../../src/lib/logger/logger';

// Unit: isolate AuditService, mock the repository (CLAUDE.md §12 — mocks live only here).
jest.mock('../../../src/app/audit/repository/audit-log.repository');

const insertAuditLog = repo.insertAuditLog as jest.MockedFunction<typeof repo.insertAuditLog>;
const queryAuditLogs = repo.queryAuditLogs as jest.MockedFunction<typeof repo.queryAuditLogs>;

function makeService(): AuditService {
  // Silent logger so a failing-write test doesn't spam stdout.
  const logger = {error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn()} as unknown as Logger;
  return new AuditService(logger);
}

const entry: AuditEntry = {
  actorUserId: 55,
  action: AuditAction.RecordRead,
  entityType: AuditEntityType.MedicalRecord,
  entityId: 800,
  metadata: {recordId: 800, consultationId: 42},
};

describe('AuditService', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('record', () => {
    it('writes autonomously on the shared db when no conn is passed', async () => {
      insertAuditLog.mockResolvedValue(undefined);
      await makeService().record(entry);
      expect(insertAuditLog).toHaveBeenCalledTimes(1);
      expect(insertAuditLog).toHaveBeenCalledWith(entry, undefined);
    });

    it('composes into a passed transaction (writes on that conn)', async () => {
      insertAuditLog.mockResolvedValue(undefined);
      const trx = {} as unknown as Knex; // stand-in for a knex transaction
      await makeService().record(entry, trx);
      expect(insertAuditLog).toHaveBeenCalledWith(entry, trx);
    });

    it('propagates a failure as AuditWriteFailedError (does not swallow) so the caller aborts', async () => {
      insertAuditLog.mockRejectedValue(new Error('deadlock detected'));
      const trx = {} as unknown as Knex;
      await expect(makeService().record(entry, trx)).rejects.toBe(AuditWriteFailedError);
      // The failing write was attempted on the caller's trx, so its rollback covers the audit row.
      expect(insertAuditLog).toHaveBeenCalledWith(entry, trx);
    });

    it('persists metadata containing ids/context only — never clinical fields', async () => {
      insertAuditLog.mockResolvedValue(undefined);
      await makeService().record(entry);
      const [persisted] = insertAuditLog.mock.calls[0];
      const keys = Object.keys(persisted.metadata ?? {});
      expect(keys).toEqual(expect.arrayContaining(['recordId', 'consultationId']));
      expect(keys).not.toContain('diagnosisText');
      expect(keys).not.toContain('notes');
    });
  });

  describe('list', () => {
    it('maps the query DTO to a filter and defaults the limit to 20', async () => {
      queryAuditLogs.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
      await makeService().list({entityType: 'medical_record', entityId: 800});
      expect(queryAuditLogs).toHaveBeenCalledWith(
        {entityType: 'medical_record', entityId: 800, actorUserId: undefined, action: undefined},
        {limit: 20, cursor: undefined},
      );
    });

    it('forwards an explicit limit and cursor', async () => {
      queryAuditLogs.mockResolvedValue({
        data: [new AuditLog({id: 1})],
        meta: {nextCursor: 'c', hasMore: true, count: 1},
      });
      await makeService().list({limit: 50, cursor: 'abc', actorUserId: 7});
      expect(queryAuditLogs).toHaveBeenCalledWith(
        {entityType: undefined, entityId: undefined, actorUserId: 7, action: undefined},
        {limit: 50, cursor: 'abc'},
      );
    });
  });

  describe('append-only (spec §4.1)', () => {
    it('exposes only record + list — no update/patch/delete path exists', () => {
      const proto = AuditService.prototype as unknown as Record<string, unknown>;
      const methods = Object.getOwnPropertyNames(proto).filter((m) => m !== 'constructor');
      expect(methods.sort()).toEqual(['list', 'record']);
      for (const forbidden of ['update', 'patch', 'delete', 'remove', 'destroy']) {
        expect(proto[forbidden]).toBeUndefined();
      }
    });
  });
});
