import type {MedicalRecord} from '../entity/medical-record.entity';
import {RecordAttachmentDto} from './record-attachment-response.dto';

// The CLINICAL response shape (spec §3.2). Produced ONLY on the owner/assigned-doctor code paths —
// there is no admin/internal path that constructs it (spec §4 rule 6). External addressing by
// public_id (UUID); numeric FK ids never leave the service. `attachments` each carry a fresh signed
// URL (never the raw key).
export class MedicalRecordDto {
  id: string; // public_id
  consultationId: string; // consultation public_id
  patientId: string; // patient_profiles public_id
  doctorId: string; // doctor_profiles public_id
  chiefComplaint: string | null;
  examinationNotes: string | null;
  diagnosisText: string | null;
  diagnosisCode: string | null;
  treatmentPlan: string | null;
  followUpInDays: number | null;
  isAmended: boolean;
  attachments: RecordAttachmentDto[];
  createdAt: string; // ISO-8601
  updatedAt: string; // ISO-8601

  private constructor(record: MedicalRecord, attachments: RecordAttachmentDto[]) {
    this.id = record.publicId;
    this.consultationId = record.consultationPublicId;
    this.patientId = record.patientPublicId;
    this.doctorId = record.doctorPublicId;
    this.chiefComplaint = record.chiefComplaint;
    this.examinationNotes = record.examinationNotes;
    this.diagnosisText = record.diagnosisText;
    this.diagnosisCode = record.diagnosisCode;
    this.treatmentPlan = record.treatmentPlan;
    this.followUpInDays = record.followUpInDays;
    this.isAmended = record.isAmended;
    this.attachments = attachments;
    this.createdAt = record.createdAt.toISOString();
    this.updatedAt = record.updatedAt.toISOString();
  }

  // `attachments` is a pre-built list of DTOs (each already carrying its per-request signed URL);
  // the list/detail caller decides whether to hydrate attachments (a list omits them to avoid N+1).
  static from(record: MedicalRecord, attachments: RecordAttachmentDto[] = []): MedicalRecordDto {
    return new MedicalRecordDto(record, attachments);
  }
}
