import type {AuditMetadata} from '../types';

// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `audit_logs` row after the repository has narrowed bigints to numbers.
export class AuditLog {
  id!: number;
  actorUserId!: number;
  action!: string;
  entityType!: string;
  entityId!: number | null;
  metadata!: AuditMetadata;
  createdAt!: Date;

  constructor(partial: Partial<AuditLog>) {
    Object.assign(this, partial);
  }
}
