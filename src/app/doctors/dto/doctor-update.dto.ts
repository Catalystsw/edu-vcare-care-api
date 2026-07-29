import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

// PATCH /doctors/me (spec §3.1). All fields optional (partial update); the service enforces
// "at least one field" and rejects an empty patch. `verificationStatus`, `userId`, `publicId`
// are ABSENT by design — the validation whitelist strips them, so they can never be injected
// (spec §4.5). `timezone`/`currency` validation happens in the service (spec §4.8).
export class DoctorUpdateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  headline?: string;

  @IsOptional()
  @IsString()
  bio?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  yearsExperience?: number;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsString({each: true})
  languages?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  consultationFee?: number;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  defaultSlotMinutes?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  timezone?: string;

  @IsOptional()
  @IsBoolean()
  isAcceptingPatients?: boolean;
}
