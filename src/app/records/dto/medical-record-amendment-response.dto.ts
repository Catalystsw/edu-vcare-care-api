import type {MedicalRecordAmendment} from '../entity/medical-record-amendment.entity';

// Amendment response DTO (spec §3.2). Visible only to the record's patient and the assigned doctor;
// never to admins or internal paths. `amendedBy` is the Identity user_id (int64) of the amending
// doctor. Only the changed clinical fields are present (NULL where unchanged).
export class MedicalRecordAmendmentDto {
  id: string; // public_id
  amendedBy: number; // Identity user_id
  amendmentReason: string;
  chiefComplaint: string | null;
  examinationNotes: string | null;
  diagnosisText: string | null;
  diagnosisCode: string | null;
  treatmentPlan: string | null;
  followUpInDays: number | null;
  createdAt: string; // ISO-8601

  private constructor(entity: MedicalRecordAmendment) {
    this.id = entity.publicId;
    this.amendedBy = entity.amendedBy;
    this.amendmentReason = entity.amendmentReason;
    this.chiefComplaint = entity.chiefComplaint;
    this.examinationNotes = entity.examinationNotes;
    this.diagnosisText = entity.diagnosisText;
    this.diagnosisCode = entity.diagnosisCode;
    this.treatmentPlan = entity.treatmentPlan;
    this.followUpInDays = entity.followUpInDays;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: MedicalRecordAmendment): MedicalRecordAmendmentDto {
    return new MedicalRecordAmendmentDto(entity);
  }
}
