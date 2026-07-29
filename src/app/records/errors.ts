import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15; spec §5). `code` is the wire-level error name in
// the platform envelope; the status is fixed here. Guard/shared errors (Unauthorized,
// ValidationError, AuditWriteFailed) come from lib/* and the audit module.

// POST /consultations/{id}/record — the consultation status is not 'completed' (spec §4 rule 1).
export const ConsultationNotCompletedError = new AppError(
  'ConsultationNotCompleted',
  409,
  'A medical record can only be created for a completed consultation',
);

// A record already exists for the consultation — service advisory check OR a unique-violation from
// uq_medical_records_consultation_id on a concurrent create (spec §4 rule 2).
export const MedicalRecordExistsError = new AppError(
  'MedicalRecordExists',
  409,
  'A medical record already exists for this consultation',
);

// Record missing, soft-deleted, OR the caller is not its patient/assigned doctor. Cross-owner and
// admin access collapse to this single 404 — never 403 — so the API never confirms a record exists
// you may not see (spec §4 rules 6, 7; §15; rbac-ownership-guard).
export const MedicalRecordNotFoundError = new AppError(
  'MedicalRecordNotFound',
  404,
  'Medical record not found',
);

// PATCH /records/{id} on a >= 24h record without `amendmentReason` (spec §4 rule 4; ADR 0004).
export const AmendmentReasonRequiredError = new AppError(
  'AmendmentReasonRequired',
  400,
  'An amendment reason is required to correct a record older than 24 hours',
);

// DELETE /records/{id}/attachments/{aid} — the attachment is missing, soft-deleted, or not on this
// record (spec §5).
export const RecordAttachmentNotFoundError = new AppError(
  'RecordAttachmentNotFound',
  404,
  'Record attachment not found',
);

// upload-url `fileType` is not in the MIME allow-list (spec §4 rule 10).
export const InvalidFileTypeError = new AppError(
  'InvalidFileType',
  400,
  'Unsupported file type',
);

// POST /records/{id}/attachments — the `fileUrl` key is not in this record's namespace (spec §4
// rule 10). The client must echo back the exact key returned by upload-url.
export const InvalidStorageKeyError = new AppError(
  'InvalidStorageKey',
  400,
  'The storage key does not belong to this record',
);

// POST /consultations/{id}/record — the consultation is missing OR the caller is not its assigned
// doctor (cross-owner → 404, never 403; spec §4 rule 3; §5).
export const ConsultationNotFoundError = new AppError(
  'ConsultationNotFound',
  404,
  'Consultation not found',
);

// Malformed opaque pagination cursor on GET /patients/{id}/records (spec §5 — BadRequest).
export const InvalidCursorError = new AppError('BadRequest', 400, 'Invalid pagination cursor');

// PATCH /records/{id} with no clinical field supplied (spec §3.1 — at least one required). Uses the
// platform ValidationError code so it envelopes identically to a DTO validation failure.
export const NoFieldsToUpdateError = new AppError(
  'ValidationError',
  400,
  'At least one clinical field is required',
);
