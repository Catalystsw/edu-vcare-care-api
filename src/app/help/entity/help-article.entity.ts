import type {Audience} from '../enums';

// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `help_articles` row after the repository has narrowed the bigint id to a number. Carries
// both the internal numeric `id` and the external `publicId` (UUID); the response DTO
// exposes only `publicId` (as `id`) — the numeric id never leaves the service.
export class HelpArticle {
  id!: number;
  publicId!: string;
  title!: string;
  body!: string;
  category!: string;
  audience!: Audience;
  isPublished!: boolean;
  createdAt!: Date;
  updatedAt!: Date;

  constructor(partial: Partial<HelpArticle>) {
    Object.assign(this, partial);
  }
}
