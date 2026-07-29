// Plain domain object (CLAUDE.md §5.1) — mirrors one append-only `medical_record_amendments` row.
// No `updatedAt`/`deletedAt`: an amendment is immutable once written (ADR 0004). Clinical columns
// snapshot only the fields that changed. `amendedBy` is an Identity user_id (a reference).
export class MedicalRecordAmendment {
  id!: number;
  publicId!: string;
  recordId!: number; // medical_records.id
  amendedBy!: number; // Identity user_id of the assigned doctor
  amendmentReason!: string;
  chiefComplaint!: string | null;
  examinationNotes!: string | null;
  diagnosisText!: string | null;
  diagnosisCode!: string | null;
  treatmentPlan!: string | null;
  followUpInDays!: number | null;
  createdAt!: Date;

  constructor(partial: Partial<MedicalRecordAmendment>) {
    Object.assign(this, partial);
  }
}
