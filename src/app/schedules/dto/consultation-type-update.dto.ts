import {IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min} from 'class-validator';

// PATCH /doctors/me/consultation-types/{id} (spec §3.1) — partial; the service requires ≥ 1
// field (400 otherwise). `doctorId`/`publicId`/`id` are not fields — whitelist strips them.
export class ConsultationTypeUpdateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  durationMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  price?: number;
}
