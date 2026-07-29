// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo/routes).
import type {PaginationMeta} from '../../lib/types/types';
import type {MedicalRecord} from './entity/medical-record.entity';
import type {RecordAttachment} from './entity/record-attachment.entity';

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// One attachment paired with a freshly-minted, per-request signed GET URL (never stored/logged).
// The service builds these (it owns the presigner); the controller maps them to the DTO.
export interface AttachmentView {
  attachment: RecordAttachment;
  signedUrl: string;
}

// A single-record service result: the clinical record + its live attachments (each signed). The
// service produces the clinical shape ONLY on the owner/assigned-doctor path (spec §4 rule 6).
export interface RecordView {
  record: MedicalRecord;
  attachments: AttachmentView[];
}

// The acting principal, resolved server-side from the verified JWT (never from client input).
export interface RecordCaller {
  userId: number; // Identity numeric user_id
  role: string;
  status: string;
}

// ── Repository row shapes (snake_case). BIGSERIAL/BIGINT arrive from pg as strings; `toEntity`
// narrows them to numbers. TIMESTAMPTZ arrive as Date. ──

export interface MedicalRecordRow {
  id: string | number;
  public_id: string;
  consultation_id: string | number;
  patient_id: string | number;
  doctor_id: string | number;
  chief_complaint: string | null;
  examination_notes: string | null;
  diagnosis_text: string | null;
  diagnosis_code: string | null;
  treatment_plan: string | null;
  follow_up_in_days: number | null;
  is_amended: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  // Joined public UUIDs — present on SELECT reads, absent on INSERT ... RETURNING.
  consultation_public_id?: string;
  patient_public_id?: string;
  doctor_public_id?: string;
}

export interface MedicalRecordAmendmentRow {
  id: string | number;
  public_id: string;
  record_id: string | number;
  amended_by: string | number;
  amendment_reason: string;
  chief_complaint: string | null;
  examination_notes: string | null;
  diagnosis_text: string | null;
  diagnosis_code: string | null;
  treatment_plan: string | null;
  follow_up_in_days: number | null;
  created_at: Date;
}

export interface RecordAttachmentRow {
  id: string | number;
  public_id: string;
  record_id: string | number;
  file_url: string;
  file_type: string;
  description: string | null;
  created_at: Date;
  deleted_at: Date | null;
}

// ── Repository inputs (camelCase; the repo maps to snake_case) ──

// The full row inserted at record creation (all ids resolved from the consultation by the service).
export interface InsertMedicalRecordInput {
  consultationId: number;
  patientId: number;
  doctorId: number;
  clinical: ClinicalFields;
}

// The set of clinical fields shared by create / in-place edit / amendment snapshot. A field left
// `undefined` is NOT written (edit path) or NOT snapshotted (amend path). `null` is a real value
// (clearing a field). Treated read-only by the repo.
export interface ClinicalFields {
  chiefComplaint?: string | null;
  examinationNotes?: string | null;
  diagnosisText?: string | null;
  diagnosisCode?: string | null;
  treatmentPlan?: string | null;
  followUpInDays?: number | null;
}

// One append-only amendment row (the changed-field snapshot + attribution + reason).
export interface InsertAmendmentInput {
  recordId: number;
  amendedBy: number; // Identity user_id
  amendmentReason: string;
  clinical: ClinicalFields;
}

// One attachment row (the validated, namespaced key + metadata).
export interface InsertAttachmentInput {
  recordId: number;
  fileUrl: string; // object-storage key
  fileType: string;
  description: string | null;
}

// Cursor + page size for GET /patients/{id}/records (fixed created_at DESC, id DESC keyset).
export interface RecordPageParams {
  limit: number;
  cursor?: string;
}

// Opaque keyset cursor over (created_at DESC, id DESC).
export interface RecordCursor {
  createdAt: string; // ISO-8601
  id: number;
}

export type {MedicalRecord};
