// Records vocabulary + non-secret policy constants (CLAUDE.md §5.8). No new PERSISTED enum: the
// clinical fields are free text and `diagnosis_code` is ICD-10 text. The audit action/entity
// vocabulary is owned by the `audit` module (AuditAction / AuditEntityType) and reused here.

// The 24h edit window (ADR 0004; spec §4 rule 4). Within this window a PATCH edits the base record
// in place; at or beyond it the clinical fields freeze and a correction is an append-only
// amendment. All window arithmetic goes through pkg/utils/time (never inline ms math).
export const EDIT_WINDOW_HOURS = 24;

// Object-storage key namespace for a record's attachments (spec §6, rule 10):
// `record-attachments/{recordPublicId}/{uuidv4}.{ext}`. The service builds the key; the client
// never supplies one.
export const ATTACHMENT_KEY_PREFIX = 'record-attachments';

// MIME allow-list → file extension (spec §3.1 / §4 rule 10). Any other type → 400 InvalidFileType.
export const ALLOWED_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

// Pagination defaults for GET /patients/{id}/records (CLAUDE.md §9).
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
