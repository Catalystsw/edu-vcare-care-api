import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

// POST /doctors/apply (spec §3.1). `timezone` IANA validity and `currency` casing are enforced
// in the service (spec §4.8) so they are unit-testable business rules; the DTO shapes the input.
export class DoctorApplyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  headline!: string;

  @IsOptional()
  @IsString()
  bio?: string | null;

  @IsInt()
  @Min(0)
  yearsExperience!: number;

  @IsArray()
  @ArrayNotEmpty()
  @IsString({each: true})
  languages!: string[];

  @IsInt()
  @Min(0)
  consultationFee!: number; // minor units

  @IsString()
  @Length(3, 3)
  currency!: string; // ISO 4217, uppercased server-side

  @IsInt()
  @Min(1)
  defaultSlotMinutes!: number;

  @IsString()
  @IsNotEmpty()
  timezone!: string; // IANA zone — validated in the service

  @IsOptional()
  @IsArray()
  @IsUUID('4', {each: true})
  specialtyIds?: string[];
}
