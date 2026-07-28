import {HelpArticleService} from '../../../src/app/help/service/help-article.service';
import {HelpArticleNotFoundError} from '../../../src/app/help/errors';
import {Audience} from '../../../src/app/help/enums';
import {HelpArticle} from '../../../src/app/help/entity/help-article.entity';
import * as repo from '../../../src/app/help/repository/help-article.repository';

// Unit: isolate HelpArticleService, mock the repository (CLAUDE.md §12 — mocks live only here).
jest.mock('../../../src/app/help/repository/help-article.repository');

const insertHelpArticle = repo.insertHelpArticle as jest.MockedFunction<typeof repo.insertHelpArticle>;
const findPublishedByPublicId = repo.findPublishedByPublicId as jest.MockedFunction<
  typeof repo.findPublishedByPublicId
>;
const updateByPublicId = repo.updateByPublicId as jest.MockedFunction<typeof repo.updateByPublicId>;
const softDeleteByPublicId = repo.softDeleteByPublicId as jest.MockedFunction<
  typeof repo.softDeleteByPublicId
>;
const listPublished = repo.listPublished as jest.MockedFunction<typeof repo.listPublished>;

const UUID = '11111111-1111-4111-8111-111111111111';

function article(overrides: Partial<HelpArticle> = {}): HelpArticle {
  return new HelpArticle({
    id: 1,
    publicId: UUID,
    title: 'Booking a visit',
    body: 'How to book…',
    category: 'appointments',
    audience: Audience.PATIENT,
    isPublished: true,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    ...overrides,
  });
}

describe('HelpArticleService', () => {
  const service = new HelpArticleService();
  beforeEach(() => jest.clearAllMocks());

  describe('listPublic (rules 1, 5, 6)', () => {
    it('defaults limit=20, sortBy=created_at, sortOrder=desc and passes audience/category filters', async () => {
      listPublished.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
      await service.listPublic({audience: Audience.DOCTOR, category: 'billing'});
      expect(listPublished).toHaveBeenCalledWith(
        {audience: Audience.DOCTOR, category: 'billing'},
        {limit: 20, cursor: undefined, sortBy: 'created_at', sortOrder: 'desc'},
      );
    });

    it('forwards explicit paging + allow-listed sort', async () => {
      listPublished.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
      await service.listPublic({limit: 50, cursor: 'c', sortBy: 'title', sortOrder: 'asc'});
      expect(listPublished).toHaveBeenCalledWith(
        {audience: undefined, category: undefined},
        {limit: 50, cursor: 'c', sortBy: 'title', sortOrder: 'asc'},
      );
    });
  });

  describe('getPublic (rules 1, 7)', () => {
    it('returns the published/live article for a valid UUID', async () => {
      const a = article();
      findPublishedByPublicId.mockResolvedValue(a);
      await expect(service.getPublic(UUID)).resolves.toBe(a);
      expect(findPublishedByPublicId).toHaveBeenCalledWith(UUID);
    });

    it('throws HelpArticleNotFound when the row is unpublished/soft-deleted/unknown (no leak)', async () => {
      findPublishedByPublicId.mockResolvedValue(null);
      await expect(service.getPublic(UUID)).rejects.toBe(HelpArticleNotFoundError);
    });

    it('rejects a syntactically invalid UUID with 400 ValidationError before any read', async () => {
      await expect(service.getPublic('not-a-uuid')).rejects.toMatchObject({
        code: 'ValidationError',
        statusCode: 400,
      });
      expect(findPublishedByPublicId).not.toHaveBeenCalled();
    });
  });

  describe('create (rule 3)', () => {
    it('defaults isPublished to false (draft) when omitted', async () => {
      insertHelpArticle.mockResolvedValue(article({isPublished: false}));
      await service.create({title: 't', body: 'b', category: 'c', audience: Audience.PATIENT});
      expect(insertHelpArticle).toHaveBeenCalledWith({
        title: 't',
        body: 'b',
        category: 'c',
        audience: Audience.PATIENT,
        isPublished: false,
      });
    });

    it('honors an explicit isPublished:true (create published)', async () => {
      insertHelpArticle.mockResolvedValue(article());
      await service.create({
        title: 't',
        body: 'b',
        category: 'c',
        audience: Audience.DOCTOR,
        isPublished: true,
      });
      expect(insertHelpArticle).toHaveBeenCalledWith(expect.objectContaining({isPublished: true}));
    });
  });

  describe('update (rules 4, 7)', () => {
    it('applies a partial patch (publish toggle) and returns the updated entity', async () => {
      const updated = article({isPublished: false});
      updateByPublicId.mockResolvedValue(updated);
      await expect(service.update(UUID, {isPublished: false})).resolves.toBe(updated);
      expect(updateByPublicId).toHaveBeenCalledWith(UUID, {isPublished: false});
    });

    it('rejects an empty patch with 400 ValidationError (at least one field required)', async () => {
      await expect(service.update(UUID, {})).rejects.toMatchObject({
        code: 'ValidationError',
        statusCode: 400,
      });
      expect(updateByPublicId).not.toHaveBeenCalled();
    });

    it('throws HelpArticleNotFound when no live row matches', async () => {
      updateByPublicId.mockResolvedValue(null);
      await expect(service.update(UUID, {title: 'x'})).rejects.toBe(HelpArticleNotFoundError);
    });

    it('rejects an invalid UUID with 400 before the write', async () => {
      await expect(service.update('bad', {title: 'x'})).rejects.toMatchObject({
        code: 'ValidationError',
      });
      expect(updateByPublicId).not.toHaveBeenCalled();
    });
  });

  describe('softDelete (rule 8)', () => {
    it('resolves when a live row was soft-deleted', async () => {
      softDeleteByPublicId.mockResolvedValue(true);
      await expect(service.softDelete(UUID)).resolves.toBeUndefined();
      expect(softDeleteByPublicId).toHaveBeenCalledWith(UUID);
    });

    it('throws HelpArticleNotFound when re-deleting an already-deleted / unknown id', async () => {
      softDeleteByPublicId.mockResolvedValue(false);
      await expect(service.softDelete(UUID)).rejects.toBe(HelpArticleNotFoundError);
    });

    it('rejects an invalid UUID with 400 before the write', async () => {
      await expect(service.softDelete('nope')).rejects.toMatchObject({code: 'ValidationError'});
      expect(softDeleteByPublicId).not.toHaveBeenCalled();
    });
  });
});
