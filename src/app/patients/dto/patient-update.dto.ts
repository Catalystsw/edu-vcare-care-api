import {IsDateString, IsOptional, IsString, MaxLength} from 'class-validator';

// Request DTO for PATCH /patients/me (spec §3.1). All fields optional (partial update / lazy
// create). `timezone` is validated for IANA validity in the SERVICE — the create-vs-update
// requirement depends on whether a row already exists (spec §4 rule 2), so it is not required
// here. The `validateBody` whitelist strips unknown keys, so userId/publicId/id/timestamps can
// never be injected (spec §4 rule 7); patients also expose NO clinical field (spec §4 rule 6).
export class PatientUpdateDto {
  @IsOptional()
  @IsDateString()
  dateOfBirth?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gender?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  bloodType?: string | null;

  @IsOptional()
  @IsString()
  allergies?: string | null;

  @IsOptional()
  @IsString()
  chronicConditions?: string | null;

  @IsOptional()
  @IsString()
  timezone?: string;
}
