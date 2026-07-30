import {Type} from 'class-transformer';
import {IsInt, IsOptional, IsString, Max, Min} from 'class-validator';

// GET /ai/inferences query DTO (ai spec §3.2). `@Type(() => Number)` coerces the string values
// Express hands us before validation.
//
// NO `sortBy` / `sortOrder`: the ordering is FIXED `created_at DESC, id DESC` — the only indexed
// sort (idx_ai_inferences_requested_by_user_id_created_at) — same posture as the audit module. A
// client-supplied sort column is never interpolated into SQL because there is no such parameter.
export class AiInferenceQueryDto {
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
