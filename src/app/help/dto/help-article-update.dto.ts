import {IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength} from 'class-validator';
import {Audience} from '../enums';

// Request DTO for PATCH /help-articles/{id} (spec §3.4). All fields optional; the service
// rejects an empty patch (400) and enforces "at least one field". Flipping `isPublished`
// is how publish/unpublish happens (spec §4.4) — there is no separate endpoint.
export class HelpArticleUpdateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  body?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsEnum(Audience)
  audience?: Audience;

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}
