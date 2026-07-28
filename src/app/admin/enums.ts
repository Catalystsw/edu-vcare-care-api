// Admin vocabulary (CLAUDE.md §5.8). The admin module owns no tables; it reuses the doctors and
// audit enums (whose values match those modules' DB CHECK constraints) and adds only a local
// decision label used in audit metadata.

// Re-exported for convenience so the module reads from one place (values unchanged).
export {VerificationStatus} from '../doctors/enums';
export {AuditAction, AuditEntityType} from '../audit/enums';

// The review decision recorded in an audit entry's metadata (ids/decision codes only — never the
// free-text reason or any PII; spec §6, audit spec §4).
export enum AdminDecision {
  Approve = 'approve',
  Reject = 'reject',
}
