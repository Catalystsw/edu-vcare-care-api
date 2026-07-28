// Doctors vocabulary (CLAUDE.md §5.8). String enum values match the DB CHECK constraints in
// the doctor_profiles / verification_documents migrations verbatim. Append-only.

// Verification lifecycle of a doctor profile. Apply sets `Pending`; the rest are admin-driven
// (US2, Identity Cases 1 & 3). Persisted to doctor_profiles.verification_status.
export enum VerificationStatus {
  Pending = 'pending',
  UnderReview = 'under_review',
  Verified = 'verified',
  Rejected = 'rejected',
  Suspended = 'suspended',
}

// Kind of credential document. Persisted to verification_documents.type.
export enum DocumentType {
  License = 'license',
  Id = 'id',
  Degree = 'degree',
}

// Review state of a verification document. Recorded as `Pending`; transitions are US2.
// Persisted to verification_documents.status.
export enum DocumentStatus {
  Pending = 'pending',
  Approved = 'approved',
  Rejected = 'rejected',
}
