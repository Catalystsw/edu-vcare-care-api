import {IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength} from 'class-validator';
import {Audience} from '../enums';

// Request DTO for POST /help-articles (spec §3.2). Validated via validateBody(). `whitelist`
// strips unknown props. `isPublished` is optional at the DTO layer; the service defaults an
// omitted value to false (draft — spec §4.3), so the wire default is unpublished.
export class HelpArticleCreateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsNotEmpty()
  body!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  category!: string;

  @IsEnum(Audience)
  audience!: Audience;

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}
