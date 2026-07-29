import {Type} from 'class-transformer';
import {IsInt, IsOptional, IsString, Matches, Max, Min} from 'class-validator';

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/;

// Query DTO for GET /consultations/calendar (spec §3.2). `from`/`to` are required calendar dates
// (doctor-tz-agnostic bounds interpreted as UTC-day edges by the service); the service rejects
// to <= from or an over-wide span. Cursor-paginated, starts_at asc.
export class CalendarQueryDto {
  @Matches(YYYY_MM_DD, {message: 'from must be YYYY-MM-DD'})
  from!: string;

  @Matches(YYYY_MM_DD, {message: 'to must be YYYY-MM-DD'})
  to!: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
