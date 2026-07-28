import {IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min} from 'class-validator';

// PATCH /records/{id} (spec §3.1). Same clinical fields (all optional; the service requires at
// least one) plus an optional `amendmentReason`. The service REQUIRES `amendmentReason` when the
// record is >= 24h old (the append-only amend path → 400 AmendmentReasonRequired if absent) and
// ignores it on the < 24h in-place edit path. The whitelist strips identity keys
// (patientId/doctorId/consultationId/isAmended) so they can never be spoofed.
export class MedicalRecordUpdateDto {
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
  diagnosisCode?: string | null;

  @IsOptional()
  @IsString()
  treatmentPlan?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  followUpInDays?: number | null;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  amendmentReason?: string;
}
