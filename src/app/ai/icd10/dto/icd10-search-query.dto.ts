import {Transform, Type} from 'class-transformer';
import {IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min} from 'class-validator';

// GET /ai/icd10/search query DTO (docs/icd10/spec.md §3.2). Validated through the shared
// `validateBody(dto, req.query)` path, which whitelists — so an unknown query param is stripped,
// never forwarded.
//
// NO `sortBy` / `sortOrder`: the ordering is FIXED — cosine distance ascending on the semantic path,
// code ascending on the exact path. Both are the only index-backed orders, and a client-supplied
// sort column is never interpolated into SQL because no such parameter exists.
export class Icd10SearchQueryDto {
  // The doctor's free text, or a bare code. `Length` is enforced at BOTH ends on purpose: a 1-char
  // query is noise that would embed to nothing useful, and the 200-char ceiling is well under the
  // seam's 8,000-char guard so an oversize query is rejected here — before it can spend a token —
  // rather than at the provider.
  //
  // This value is NEVER PERSISTED anywhere (ADR 0011, extended to search queries in ADR 0013): a
  // doctor's query can be as clinically identifying as a complaint. It lives in memory for the
  // request, becomes a sha256 cache key, and is gone.
  @IsString()
  @Transform(({value}) => (typeof value === 'string' ? value.trim() : value))
  @Length(2, 200)
  q!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  // The hard ceiling; the service clamps further to env.icd10.maxLimit (default 25). Two layers
  // because this one bounds what the DTO will even accept, and the env one is the operator's dial.
  @Max(100)
  limit?: number;

  // Widen the search to non-billable category headers. Off by default: a header code on a medical
  // record is a coding error, so the safe default is to return only codes a doctor can actually
  // assign. Express gives us the string 'true'/'false', hence the explicit transform.
  @IsOptional()
  @Transform(({value}) => (typeof value === 'string' ? value === 'true' : value))
  @IsBoolean()
  includeHeaders?: boolean;
}
