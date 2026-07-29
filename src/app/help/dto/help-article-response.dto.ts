import type {HelpArticle} from '../entity/help-article.entity';
import type {Audience} from '../enums';

// Response DTO (CLAUDE.md §5.3) — controllers return this, never the entity. `id` is the
// EXTERNAL public_id (UUID); the numeric internal id is never exposed (spec §1, decision #8).
// Mirrors the contract schema `HelpArticle`. `createdAt` is serialized as an ISO-8601 string.
export class HelpArticleResponseDto {
  id: string;
  title: string;
  body: string;
  category: string;
  audience: Audience;
  isPublished: boolean;
  createdAt: string;

  private constructor(entity: HelpArticle) {
    this.id = entity.publicId;
    this.title = entity.title;
    this.body = entity.body;
    this.category = entity.category;
    this.audience = entity.audience;
    this.isPublished = entity.isPublished;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: HelpArticle): HelpArticleResponseDto {
    return new HelpArticleResponseDto(entity);
  }
}
