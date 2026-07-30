import {Transform} from 'class-transformer';
import {IsNotEmpty, IsString, MaxLength, MinLength} from 'class-validator';
import {normalizeComplaintText} from '../../../pkg/utils/string';

// POST /ai/complaint-parses request body (ai spec §3.2).
//
// NORMALIZE BEFORE VALIDATE. The `@Transform` runs inside `plainToInstance` (lib/validation
// `validateBody`), so the bounds below are checked against the NORMALIZED value — a 2,400-character
// string of zero-width padding is a 400, not a 2,000-token bill. The service therefore only ever
// sees normalized text, and `input_chars`/`input_sha256` derive from that same value.
//
// `whitelist` strips unknown keys, and there is no other accepted field: no model override, no
// prompt override, no `userId` — the acting user comes from the verified JWT.
export class ComplaintParseRequestDto {
  @Transform(({value}) => (typeof value === 'string' ? normalizeComplaintText(value) : value))
  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(2000)
  text!: string;
}
