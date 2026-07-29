import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15). The `code` is the wire-level error name.

// `AuditService.record` could not persist the entry. Propagated so the audited (clinical)
// access fails — a write that cannot be audited must not proceed (CLAUDE.md §13/§15, spec §5).
export const AuditWriteFailedError = new AppError('AuditWriteFailed', 500, 'Failed to persist audit entry');

// Malformed opaque cursor on GET /audit-logs (spec §5 — BadRequest).
export const InvalidCursorError = new AppError('BadRequest', 400, 'Invalid pagination cursor');
