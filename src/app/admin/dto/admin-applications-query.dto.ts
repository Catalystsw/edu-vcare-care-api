import {Type} from 'class-transformer';
import {IsEnum, IsInt, IsOptional, IsString, Max, Min} from 'class-validator';
import {VerificationStatus} from '../../doctors/enums';

// Request query DTO for GET /admin/applications (spec §3.1). All params optional and AND-combined;
// `@Type(() => Number)` coerces the string query values Express hands us before validation. The
// contract declares NO sortBy/sortOrder — ordering is fixed server-side `created_at DESC, id DESC`
// (spec §8 #7). An invalid `status`/`limit` is a 400 (validateBody).
export class AdminApplicationsQueryDto {
  // One of the doctor verification lifecycle values; anything else → 400.
  @IsOptional()
  @IsEnum(VerificationStatus)
  status?: VerificationStatus;

  // Opaque keyset cursor from a prior meta.nextCursor.
  @IsOptional()
  @IsString()
  cursor?: string;

  // Page size (default 20 applied in the service; hard cap 100).
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
