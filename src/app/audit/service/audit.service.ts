import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {Logger} from '../../../lib/logger/logger';
import type {AuditLog} from '../entity/audit-log.entity';
import type {AuditLogQueryDto} from '../dto/audit-log-query.dto';
import {AuditWriteFailedError} from '../errors';
import {insertAuditLog, queryAuditLogs} from '../repository/audit-log.repository';
import type {AuditEntry, Page} from '../types';

const DEFAULT_LIMIT = 20;

// The reusable audit seam (spec §1, §4). US2/US5 inject this and call `record(...)`; nothing
// outside this module touches `audit_logs` directly. Append-only: there is deliberately NO
// update/patch/delete method here — corrections are new entries (spec §4.1).
@injectable()
export class AuditService {
  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // Write one audit entry. Pass `conn` (a trx) to make the row atomic with the audited write;
  // omit it to write autonomously on the shared db. On failure this throws
  // AuditWriteFailedError and does NOT swallow — so a clinical access that cannot be audited
  // fails (CLAUDE.md §13/§15, spec §4.2/§4.3). A passed-conn failure propagates identically,
  // aborting the caller's transaction.
  async record(entry: AuditEntry, conn?: Knex): Promise<void> {
    try {
      await insertAuditLog(entry, conn);
    } catch (err) {
      // Log ids/context only — never clinical content or PII (CLAUDE.md §8, spec §6).
      this.logger.error('Audit write failed', {
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        actorUserId: entry.actorUserId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw AuditWriteFailedError;
    }
  }

  // Admin query surface — cursor-paginated, fixed (created_at DESC, id DESC) ordering.
  async list(query: AuditLogQueryDto): Promise<Page<AuditLog>> {
    return queryAuditLogs(
      {
        entityType: query.entityType,
        entityId: query.entityId,
        actorUserId: query.actorUserId,
        action: query.action,
      },
      {limit: query.limit ?? DEFAULT_LIMIT, cursor: query.cursor},
    );
  }
}
