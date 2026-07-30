import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {AiUrgency} from '../enums';

// The MODEL-OUTPUT DTO (ai spec §6.2 step 4) — NOT a request DTO.
//
// Model output is UNTRUSTED INPUT. The provider's `strict: true` JSON Schema is a convenience, not
// a guarantee: this DTO is the real enforcement of every bound, so pruning a keyword from the schema
// constant (if the provider ever rejects it) changes nothing about what Care will accept.
//
// It is validated MORE STRICTLY than `validateBody`: the caller uses
// `{whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true}`, so an unknown key from
// the model is a REJECTION, not a silent strip — a smuggled field must never survive. And a failure
// raises `AiOutputInvalid` (502), never `ValidationError` (400): a model failure is not a client error.
//
// `@IsDefined()` guards every field because `strict: true` requires all of them; the nullable fields
// use `@ValidateIf(… !== null)` so an explicit `null` passes while `undefined` still fails.
export class ComplaintParseOutputDto {
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({each: true})
  @IsNotEmpty({each: true})
  @MaxLength(80, {each: true})
  symptoms!: string[];

  @IsDefined()
  @ValidateIf((o: ComplaintParseOutputDto) => o.durationDays !== null)
  @IsInt()
  @Min(0)
  @Max(3650)
  durationDays!: number | null;

  @IsDefined()
  @IsEnum(AiUrgency)
  urgency!: AiUrgency;

  // The RAW model proposal. It is allow-listed against the specialty catalog afterwards; an unknown
  // slug becomes null. Matching the catalog's own lowercase url-safe pattern here keeps an
  // obviously-fabricated value out before the lookup even happens.
  @IsDefined()
  @ValidateIf((o: ComplaintParseOutputDto) => o.suggestedSpecialtySlug !== null)
  @IsString()
  @MaxLength(140)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  suggestedSpecialtySlug!: string | null;

  @IsDefined()
  @IsBoolean()
  redFlag!: boolean;
}
