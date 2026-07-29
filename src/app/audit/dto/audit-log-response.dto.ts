import type {AuditLog} from '../entity/audit-log.entity';
import type {AuditMetadata} from '../types';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. Exposes ONLY
// ids/context (mirrors contract schema `AuditLog`); the row has no clinical field, so none
// can leak. `createdAt` is serialized as an ISO-8601 string.
export class AuditLogResponseDto {
  id: number;
  actorUserId: number;
  action: string;
  entityType: string;
  entityId: number | null;
  metadata: AuditMetadata;
  createdAt: string;

  private constructor(entity: AuditLog) {
    this.id = entity.id;
    this.actorUserId = entity.actorUserId;
    this.action = entity.action;
    this.entityType = entity.entityType;
    this.entityId = entity.entityId;
    this.metadata = entity.metadata;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: AuditLog): AuditLogResponseDto {
    return new AuditLogResponseDto(entity);
  }
}
