import {IsNotEmpty, IsOptional, IsString, Matches, MaxLength} from 'class-validator';

// Request DTO for POST /specialties (spec §3.2). Validated via validateBody(); `whitelist`
// strips unknown props (so no `id`/`publicId` injection). `slug` is restricted to a lowercase
// url-safe pattern (input safety, spec §6) and is immutable once created (the update DTO omits it).
export class SpecialtyCreateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(140)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'slug must be lowercase url-safe (a-z, 0-9, hyphen-separated)',
  })
  slug!: string;

  @IsOptional()
  @IsString()
  description?: string;
}
