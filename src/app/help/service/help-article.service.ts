import {validate as isUuid} from 'uuid';
import {injectable} from 'tsyringe';
import {AppError} from '../../../lib/error/AppError';
import type {HelpArticle} from '../entity/help-article.entity';
import {HelpArticleNotFoundError} from '../errors';
import {
  findPublishedByPublicId,
  insertHelpArticle,
  listPublished,
  softDeleteByPublicId,
  updateByPublicId,
} from '../repository/help-article.repository';
import type {
  HelpArticleFilter,
  HelpArticlePageParams,
  HelpArticlePatch,
  NewHelpArticle,
  Page,
} from '../types';

const DEFAULT_LIMIT = 20;

// Help business logic (spec §4). No multi-table write → no explicit transaction (spec §4.9);
// every write still routes through here and throws AppError. A public read sees only
// published/live rows; admin resolution/writes act on live rows by public_id.
@injectable()
export class HelpArticleService {
  // PUBLIC list — published/live only, optional audience/category equality, cursor-paginated.
  async listPublic(query: {
    audience?: HelpArticleFilter['audience'];
    category?: string;
    cursor?: string;
    limit?: number;
    sortBy?: HelpArticlePageParams['sortBy'];
    sortOrder?: HelpArticlePageParams['sortOrder'];
  }): Promise<Page<HelpArticle>> {
    return listPublished(
      {audience: query.audience, category: query.category},
      {
        limit: query.limit ?? DEFAULT_LIMIT,
        cursor: query.cursor,
        sortBy: query.sortBy ?? 'created_at',
        sortOrder: query.sortOrder ?? 'desc',
      },
    );
  }

  // PUBLIC detail — resolves by public_id; 404 unless published + live (spec §3.3, §4.1).
  async getPublic(publicId: string): Promise<HelpArticle> {
    this.assertUuid(publicId);
    const article = await findPublishedByPublicId(publicId);
    if (!article) throw HelpArticleNotFoundError;
    return article;
  }

  // ADMIN create — an omitted `isPublished` defaults to false (draft, spec §4.3).
  async create(input: {
    title: string;
    body: string;
    category: string;
    audience: NewHelpArticle['audience'];
    isPublished?: boolean;
  }): Promise<HelpArticle> {
    return insertHelpArticle({
      title: input.title,
      body: input.body,
      category: input.category,
      audience: input.audience,
      isPublished: input.isPublished ?? false,
    });
  }

  // ADMIN update — partial patch by public_id (may flip publish state); 404 if no live row.
  async update(publicId: string, patch: HelpArticlePatch): Promise<HelpArticle> {
    this.assertUuid(publicId);
    if (!this.hasAtLeastOneField(patch)) {
      throw new AppError('ValidationError', 400, 'At least one field is required');
    }
    const updated = await updateByPublicId(publicId, patch);
    if (!updated) throw HelpArticleNotFoundError;
    return updated;
  }

  // ADMIN delete — soft-delete by public_id; 404 if already deleted / unknown (spec §4.8).
  async softDelete(publicId: string): Promise<void> {
    this.assertUuid(publicId);
    const deleted = await softDeleteByPublicId(publicId);
    if (!deleted) throw HelpArticleNotFoundError;
  }

  // A syntactically invalid UUID is a client error (400), NOT a 404 (spec §4.7). The numeric
  // internal id is never accepted here.
  private assertUuid(id: string): void {
    if (!isUuid(id)) {
      throw new AppError('ValidationError', 400, 'Invalid help article id');
    }
  }

  private hasAtLeastOneField(patch: HelpArticlePatch): boolean {
    return (
      patch.title !== undefined ||
      patch.body !== undefined ||
      patch.category !== undefined ||
      patch.audience !== undefined ||
      patch.isPublished !== undefined
    );
  }
}
