import {IsNotEmpty, IsOptional, IsString, MaxLength} from 'class-validator';

// Request DTO for PATCH /specialties/{id} (spec §3.3). Partial — all fields optional; the
// service rejects an empty patch (400). `slug` is intentionally ABSENT (immutable after create,
// spec §4 rule 2): even if a client sends `slug`, `whitelist` strips it so it is never written.
export class SpecialtyUpdateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;
}
