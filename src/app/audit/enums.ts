// Audit vocabulary (CLAUDE.md §5.8). String enum values are persisted verbatim to
// `audit_logs.action VARCHAR(80)` / `entity_type VARCHAR(60)`. Append-only: consumer
// stories (US2 admin, US5 records) extend these lists; existing values never change.

// Dotted verbs describing WHAT happened. Persisted to `action`.
export enum AuditAction {
  RecordRead = 'record.read',
  RecordsListed = 'records.listed',
  RecordCreate = 'record.create',
  RecordAmend = 'record.amend',
  RecordUpdate = 'record.update',
  RecordAttachmentAdd = 'record.attachment.add',
  RecordAttachmentRemove = 'record.attachment.remove',
  DoctorApprove = 'doctor.approve',
  DoctorReject = 'doctor.reject',
  DoctorSuspend = 'doctor.suspend',
  DoctorSuspendConsultationsFlagged = 'doctor.suspend.consultations_flagged',
  // Phase-2a AI (docs/ai/spec.md §11). Every persisted parse attempt is attested; a red flag adds a
  // second entry. Metadata is scalars only — NEVER the complaint, the model output, or a symptom
  // label (only counts and the non-reversible input_sha256 fingerprint).
  AiComplaintParse = 'ai.complaint_parse',
  AiRedFlagEscalated = 'ai.red_flag_escalated',
}

// The kind of resource an entry is about. Persisted to `entity_type`.
export enum AuditEntityType {
  MedicalRecord = 'medical_record',
  RecordAttachment = 'record_attachment',
  Consultation = 'consultation',
  DoctorProfile = 'doctor_profile',
  PatientProfile = 'patient_profile',
  Specialty = 'specialty',
  HelpArticle = 'help_article',
  // An `ai_inferences` row — a spend-and-outcome record, NOT a clinical record (ai spec §2.1).
  AiInference = 'ai_inference',
}
