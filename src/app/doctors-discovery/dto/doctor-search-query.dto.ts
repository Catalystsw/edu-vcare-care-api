import {Type} from 'class-transformer';
import {IsInt, IsIn, IsOptional, IsString, Matches, Max, Min} from 'class-validator';

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

// Query DTO for GET /doctors — search (spec §3.1). Validated by `validateBody(DoctorSearchQueryDto,
// req.query)` with whitelist (unknown keys stripped). `@Type(() => Number)` coerces the string
// query values Express hands us before validation. NOTE: `sortBy` is intentionally NOT constrained
// here — an out-of-allow-list value must surface as `400 InvalidSortField` (a distinct code, spec
// §5), which the service raises after mapping; a generic `ValidationError` would hide it.
export class DoctorSearchQueryDto {
  @IsOptional()
  @IsString()
  specialty?: string; // specialty slug

  @IsOptional()
  @IsString()
  language?: string; // single ISO language code

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minFee?: number; // minor units

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxFee?: number; // minor units

  @IsOptional()
  @Matches(YYYY_MM_DD, {message: 'availableFrom must be YYYY-MM-DD'})
  availableFrom?: string; // best-effort secondary filter (spec §4.3 rule 10)

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  sortBy?: string; // allow-listed in the service → InvalidSortField on a miss

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
