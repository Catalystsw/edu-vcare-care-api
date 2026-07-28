// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo).
import type {PaginationMeta} from '../../lib/types/types';
import type {AuditAction, AuditEntityType} from './enums';

// Ids/context only — NEVER clinical content or PII. Values are constrained to scalars so a
// caller cannot smuggle an object of free clinical text into the trail (spec §4.4, §6).
export type AuditMetadata = Record<string, string | number | boolean | null>;

// The writer seam US2/US5 depend on. `actorUserId` is set server-side from the verified JWT
// subject (`req.user.userId`), never from client input.
export interface AuditEntry {
  actorUserId: number; // Identity user_id → actor_user_id
  action: AuditAction; // → action VARCHAR(80)
  entityType: AuditEntityType; // → entity_type VARCHAR(60)
  entityId: number | null; // → entity_id, or null when not row-scoped
  metadata?: AuditMetadata; // → metadata JSONB; defaults to {}
}

// Optional, AND-combined admin query filters (all index-backed — spec §2 indexes).
export interface AuditLogFilter {
  entityType?: string;
  entityId?: number;
  actorUserId?: number;
  action?: string;
}

// Keyset cursor over the fixed (created_at DESC, id DESC) ordering.
export interface AuditLogCursor {
  createdAt: string; // ISO-8601
  id: number;
}

// Page request passed to the repository keyset read.
export interface AuditLogPageParams {
  limit: number;
  cursor?: string;
}

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// Raw `audit_logs` row (snake_case) as returned by the repository SELECT. BIGSERIAL/BIGINT
// arrive from pg as strings; `toEntity` narrows them to numbers.
export interface AuditLogRow {
  id: string | number;
  actor_user_id: string | number;
  action: string;
  entity_type: string;
  entity_id: string | number | null;
  metadata: AuditMetadata;
  created_at: Date;
}
