import {Type} from 'class-transformer';
import {IsEnum, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min} from 'class-validator';
import {Audience} from '../enums';
import {HELP_ARTICLE_SORTABLE} from '../types';

// Query DTO for GET /help-articles (spec §3.1). Validated via validateBody(req.query).
// `@Type(() => Number)` coerces the string Express hands us for `limit`. `sortBy` is bound
// to the server-side allow-list (spec §4 rule 6) — any other value is rejected 400 BEFORE
// the query runs, so no unlisted identifier ever reaches the SQL.
export class HelpArticleQueryDto {
  @IsOptional()
  @IsEnum(Audience)
  audience?: Audience;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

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
  @IsIn(HELP_ARTICLE_SORTABLE)
  sortBy?: (typeof HELP_ARTICLE_SORTABLE)[number];

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
