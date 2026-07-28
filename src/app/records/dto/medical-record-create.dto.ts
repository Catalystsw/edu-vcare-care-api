import {IsInt, IsOptional, IsString, MaxLength, Min} from 'class-validator';

// POST /consultations/{id}/record (spec §3.1). All clinical fields optional; the service resolves
// consultation_id/patient_id/doctor_id from the completed consultation, NEVER from the body. The
// validator whitelist strips any unknown/identity keys (patientId/doctorId/consultationId).
export class MedicalRecordCreateDto {
  @IsOptional()
  @IsString()
  chiefComplaint?: string | null;

  @IsOptional()
  @IsString()
  examinationNotes?: string | null;

  @IsOptional()
  @IsString()
  diagnosisText?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  diagnosisCode?: string | null; // ICD-10

  @IsOptional()
  @IsString()
  treatmentPlan?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  followUpInDays?: number | null;
}
