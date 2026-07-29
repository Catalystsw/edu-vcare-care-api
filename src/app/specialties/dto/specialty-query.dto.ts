import {Type} from 'class-transformer';
import {IsIn, IsInt, IsOptional, IsString, Max, Min} from 'class-validator';
import {SPECIALTY_SORTABLE} from '../types';

// Query DTO for GET /specialties (spec §3.1). Validated via validateBody(req.query).
// `@Type(() => Number)` coerces the string Express hands us for `limit`. `sortBy` is bound to
// the server-side allow-list (spec §4 rule 6) — any other value is rejected 400 BEFORE the
// query runs, so no unlisted identifier ever reaches the SQL (injection-safe).
export class SpecialtyQueryDto {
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
  @IsIn(SPECIALTY_SORTABLE)
  sortBy?: (typeof SPECIALTY_SORTABLE)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
