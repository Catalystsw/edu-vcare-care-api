import {Type} from 'class-transformer';
import {IsInt, IsOptional, IsString, Matches, Max, Min} from 'class-validator';

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

// Query DTO for GET /doctors/me/exceptions (spec §3, §3.3). Cursor-paginated; optional [from, to)
// window (inclusive from, exclusive to) narrows the availability read. `@Type(() => Number)`
// coerces the string query values Express hands us before validation.
export class ScheduleExceptionQueryDto {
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
  @Matches(YYYY_MM_DD, {message: 'from must be YYYY-MM-DD'})
  from?: string;

  @IsOptional()
  @Matches(YYYY_MM_DD, {message: 'to must be YYYY-MM-DD'})
  to?: string;
}
