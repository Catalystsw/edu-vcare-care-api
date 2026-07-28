// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `medical_records` row after the repository has narrowed bigints to numbers. Timestamps stay
// Date (TIMESTAMPTZ UTC). `createdAt` anchors the 24h edit-vs-amend window (ADR 0004).
export class MedicalRecord {
  id!: number;
  publicId!: string;
  consultationId!: number; // consultations.id
  patientId!: number; // patient_profiles.id
  doctorId!: number; // doctor_profiles.id (the assigned doctor)
  chiefComplaint!: string | null;
  examinationNotes!: string | null;
  diagnosisText!: string | null;
  diagnosisCode!: string | null;
  treatmentPlan!: string | null;
  followUpInDays!: number | null;
  isAmended!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
  deletedAt!: Date | null;

  // Public UUIDs of the related rows, populated by the repository read-query joins (or set by the
  // service on the create path from the already-loaded consultation). The external DTO addresses
  // by these, never by the internal numeric FK ids (PRD #8). Empty string until resolved.
  consultationPublicId = '';
  patientPublicId = '';
  doctorPublicId = '';

  constructor(partial: Partial<MedicalRecord>) {
    Object.assign(this, partial);
  }
}
