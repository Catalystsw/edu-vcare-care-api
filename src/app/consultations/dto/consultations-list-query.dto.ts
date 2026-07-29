import {Type} from 'class-transformer';
import {IsEnum, IsIn, IsInt, IsOptional, IsString, Max, Min} from 'class-validator';
import {ConsultationStatus, ListRole} from '../enums';

// Query DTO for GET /consultations (spec §3.2). Cursor-paginated; `role` selects patient- vs
// doctor-scoped listing (default patient), `status` optionally filters. `sortBy` is constrained to
// the per-endpoint allow-list. `@Type(() => Number)` coerces Express's string query values.
export class ConsultationsListQueryDto {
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
  @IsEnum(ConsultationStatus)
  status?: ConsultationStatus;

  @IsOptional()
  @IsEnum(ListRole)
  role?: ListRole;

  @IsOptional()
  @IsIn(['created_at', 'starts_at'])
  sortBy?: 'created_at' | 'starts_at';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
