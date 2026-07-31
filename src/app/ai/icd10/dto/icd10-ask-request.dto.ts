import {Transform} from 'class-transformer';
import {IsBoolean, IsOptional, IsString, Length} from 'class-validator';

// POST /ai/icd10/ask body DTO (docs/icd10/spec.md §5b.1).
//
// The question is NEVER PERSISTED — not in a table, not in a log line, not as a cache key. A
// doctor's clinical note is at least as identifying as a patient complaint, so ADR 0011 applies
// unchanged. It lives in memory for the request and is gone.
export class Icd10AskRequestDto {
  // A clinical note or question. Wider than /search's 200 because the whole point is to give the
  // model context ("55yo, fell on outstretched hand, pain and swelling at the left wrist"). Still
  // bounded well under the seam's limit so an oversize body is rejected before a token is spent.
  @IsString()
  @Transform(({value}) => (typeof value === 'string' ? value.trim() : value))
  @Length(10, 1000)
  question!: string;

  // Widen retrieval to non-billable category headers. Off by default, same as /search: a header
  // code must never look assignable.
  @IsOptional()
  @Transform(({value}) => (typeof value === 'string' ? value === 'true' : value))
  @IsBoolean()
  includeHeaders?: boolean;
}
