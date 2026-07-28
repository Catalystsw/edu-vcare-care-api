import {Type} from 'class-transformer';
import {IsInt, IsOptional, IsString, Max, MaxLength, Min} from 'class-validator';

// Request query DTO for GET /audit-logs (spec §3). All filters optional and AND-combined.
// `@Type(() => Number)` coerces the string query values Express hands us before validation.
// The contract declares NO sortBy/sortOrder — ordering is fixed server-side (spec §8 #1).
export class AuditLogQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  entityType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  entityId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  actorUserId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  action?: string;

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
