import {IsInt, IsNotEmpty, IsString, MaxLength, Min} from 'class-validator';

// POST /doctors/me/consultation-types (spec §3.1). duration > 0 and price >= 0 are also DB
// invariants (rule 6). `doctorId`/`publicId`/`id` are not fields — whitelist strips unknown keys.
export class ConsultationTypeCreateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsInt()
  @Min(1)
  durationMinutes!: number; // slot slice size

  @IsInt()
  @Min(0)
  price!: number; // minor units
}
