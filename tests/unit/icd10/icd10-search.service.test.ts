import {Icd10Code} from '../../../src/app/ai/icd10/entity/icd10-code.entity';
import {
  Icd10CatalogEmptyError,
  Icd10EmbeddingInvalidError,
  Icd10SearchDisabledError,
  Icd10SearchUnavailableError,
} from '../../../src/app/ai/icd10/errors';
import * as repo from '../../../src/app/ai/icd10/repository/icd10-code.repository';
import {Icd10SearchService} from '../../../src/app/ai/icd10/service/icd10-search.service';
import {env} from '../../../src/lib/config/env';
import {llmOutputInvalid, llmUnavailable} from '../../../src/lib/llm-client/errors';

// Unit: the search service's GUARD ORDER and failure mapping (icd10 spec §4, §13). Every
// collaborator is mocked — this is the only place mocks live (CLAUDE.md §12).
jest.mock('../../../src/app/ai/icd10/repository/icd10-code.repository');

const mockRepo = repo as jest.Mocked<typeof repo>;

const code = (over: Partial<Icd10Code> = {}): Icd10Code =>
  new Icd10Code({
    id: 1,
    code: 'I21.9',
    codeDotless: 'I219',
    description: 'Acute myocardial infarction, unspecified',
    shortDescription: null,
    isBillable: true,
    chapterNumber: 9,
    chapterDesc: 'Circulatory',
    sectionId: 'I20-I25',
    sectionDesc: 'Ischemic heart diseases',
    parentCode: 'I21',
    inclusionTerms: [],
    indexTerms: [],
    score: 1,
    ...over,
  });

const makeService = () => {
  const embeddings = {
    embedOne: jest.fn().mockResolvedValue({vector: [0.1, 0.2], usage: {totalTokens: 7}}),
    isBreakerOpen: jest.fn().mockResolvedValue(false),
  };
  const guard = {
    cacheKey: jest.fn().mockReturnValue('icd10:q:key'),
    getCachedEmbedding: jest.fn().mockResolvedValue(null),
    setCachedEmbedding: jest.fn().mockResolvedValue(undefined),
    reserve: jest.fn().mockResolvedValue({globalKey: 'g', userKey: 'u', reserved: 120}),
    reconcile: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const logger = {info: jest.fn(), warn: jest.fn(), error: jest.fn()};
  const service = new Icd10SearchService(
    embeddings as unknown as ConstructorParameters<typeof Icd10SearchService>[0],
    guard as unknown as ConstructorParameters<typeof Icd10SearchService>[1],
    logger as unknown as ConstructorParameters<typeof Icd10SearchService>[2],
  );
  return {service, embeddings, guard, logger};
};

const params = {query: 'heart attack', limit: 10, includeHeaders: false, userId: 42};

describe('Icd10SearchService (icd10 spec §4)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (env.icd10 as {enabled: boolean}).enabled = true;
    mockRepo.hasEmbeddedCodes.mockResolvedValue(true);
    mockRepo.searchByEmbedding.mockResolvedValue([code()]);
    mockRepo.findByCodeDotless.mockResolvedValue(null);
    mockRepo.findChildren.mockResolvedValue([]);
  });

  describe('the kill switch, checked first', () => {
    it('should reject with no Redis, no DB and no provider call when disabled', async () => {
      (env.icd10 as {enabled: boolean}).enabled = false;
      const {service, embeddings, guard} = makeService();

      await expect(service.search(params)).rejects.toBe(Icd10SearchDisabledError);
      expect(embeddings.embedOne).not.toHaveBeenCalled();
      expect(guard.reserve).not.toHaveBeenCalled();
      expect(mockRepo.hasEmbeddedCodes).not.toHaveBeenCalled();
    });
  });

  describe('the exact-code short-circuit', () => {
    it('should answer a bare code from the index, spending nothing', async () => {
      mockRepo.findByCodeDotless.mockResolvedValue(code());
      const {service, embeddings, guard} = makeService();

      const result = await service.search({...params, query: 'I21.9'});

      expect(result.mode).toBe('exact_code');
      expect(result.tokensSpent).toBe(0);
      expect(result.results[0].code).toBe('I21.9');
      expect(embeddings.embedOne).not.toHaveBeenCalled();
      expect(guard.reserve).not.toHaveBeenCalled();
    });

    // It needs neither the breaker nor the budget, so it must keep working during an outage.
    it('should work with the breaker open and the catalog un-embedded', async () => {
      mockRepo.findByCodeDotless.mockResolvedValue(code());
      mockRepo.hasEmbeddedCodes.mockResolvedValue(false);
      const {service, embeddings} = makeService();
      embeddings.isBreakerOpen.mockResolvedValue(true);

      await expect(service.search({...params, query: 'I21.9'})).resolves.toMatchObject({mode: 'exact_code'});
    });

    // A fuzzy list of lookalike codes here is how a wrong code ends up on a record.
    it('should return an EMPTY exact result rather than fall through to semantic search', async () => {
      const {service, embeddings} = makeService();

      const result = await service.search({...params, query: 'I99.9'});

      expect(result).toMatchObject({mode: 'exact_code', results: []});
      expect(embeddings.embedOne).not.toHaveBeenCalled();
    });

    it('should expand a category into its billable children', async () => {
      mockRepo.findByCodeDotless.mockResolvedValue(code({code: 'I21', isBillable: false}));
      mockRepo.findChildren.mockResolvedValue([code()]);
      const {service} = makeService();

      const result = await service.search({...params, query: 'I21'});

      // The non-billable header itself is withheld: it must never look assignable.
      expect(result.results.map((r) => r.code)).toEqual(['I21.9']);
    });
  });

  describe('the catalog check', () => {
    it('should raise a DISTINCT error when nothing has been ingested', async () => {
      mockRepo.hasEmbeddedCodes.mockResolvedValue(false);
      const {service, guard} = makeService();

      await expect(service.search(params)).rejects.toBe(Icd10CatalogEmptyError);
      expect(guard.reserve).not.toHaveBeenCalled();
    });
  });

  describe('the query cache', () => {
    it('should skip the provider and the budget entirely on a hit', async () => {
      const {service, embeddings, guard} = makeService();
      guard.getCachedEmbedding.mockResolvedValue([0.3, 0.4]);

      const result = await service.search(params);

      expect(result).toMatchObject({mode: 'semantic', cached: true, tokensSpent: 0});
      expect(embeddings.embedOne).not.toHaveBeenCalled();
      expect(guard.reserve).not.toHaveBeenCalled();
      expect(mockRepo.searchByEmbedding).toHaveBeenCalledWith(expect.objectContaining({embedding: [0.3, 0.4]}));
    });

    it('should cache the vector after a successful embed', async () => {
      const {service, guard} = makeService();

      await service.search(params);

      expect(guard.setCachedEmbedding).toHaveBeenCalledWith('icd10:q:key', [0.1, 0.2]);
    });
  });

  describe('the spend guard', () => {
    // An open breaker must never touch the budget.
    it('should check the breaker BEFORE reserving', async () => {
      const {service, guard, embeddings} = makeService();
      embeddings.isBreakerOpen.mockResolvedValue(true);

      await expect(service.search(params)).rejects.toBe(Icd10SearchUnavailableError);
      expect(guard.reserve).not.toHaveBeenCalled();
    });

    it('should reconcile the provider’s real token count on success', async () => {
      const {service, guard} = makeService();

      const result = await service.search(params);

      expect(result.tokensSpent).toBe(7);
      expect(guard.reconcile).toHaveBeenCalledWith(expect.objectContaining({reserved: 120}), 7);
    });

    // Otherwise a thrown error strands the whole worst-case reservation for the rest of the day.
    it('should reconcile even when the provider call throws', async () => {
      const {service, guard, embeddings} = makeService();
      embeddings.embedOne.mockRejectedValue(llmUnavailable());

      await expect(service.search(params)).rejects.toBe(Icd10SearchUnavailableError);
      expect(guard.reconcile).toHaveBeenCalledWith(expect.anything(), 0);
    });

    // A failed call may still have been billed; dropping that drifts the counter DOWN.
    it('should reconcile the usage carried on a failed provider call', async () => {
      const {service, guard, embeddings} = makeService();
      embeddings.embedOne.mockRejectedValue(
        llmUnavailable({usage: {inputTokens: 5, outputTokens: 0, totalTokens: 5}}),
      );

      await expect(service.search(params)).rejects.toBeDefined();
      expect(guard.reconcile).toHaveBeenCalledWith(expect.anything(), 5);
    });
  });

  describe('failure mapping — provider internals never reach the client', () => {
    it('should map an unusable vector to a 502, not a 503', async () => {
      const {service, embeddings} = makeService();
      embeddings.embedOne.mockRejectedValue(llmOutputInvalid());

      await expect(service.search(params)).rejects.toBe(Icd10EmbeddingInvalidError);
    });

    it('should collapse an unexpected non-seam error into the generic 503', async () => {
      const {service, embeddings} = makeService();
      embeddings.embedOne.mockRejectedValue(new TypeError('internal detail'));

      await expect(service.search(params)).rejects.toBe(Icd10SearchUnavailableError);
    });
  });

  describe('parameters', () => {
    it('should clamp the limit to the operator ceiling', async () => {
      const {service} = makeService();

      await service.search({...params, limit: 999});

      expect(mockRepo.searchByEmbedding).toHaveBeenCalledWith(
        expect.objectContaining({limit: env.icd10.maxLimit, minScore: env.icd10.minScore}),
      );
    });

    it('should embed the NORMALIZED query, so one question is one cache entry', async () => {
      const {service, embeddings, guard} = makeService();

      const result = await service.search({...params, query: '  heart   attack '});

      expect(embeddings.embedOne).toHaveBeenCalledWith('heart attack', undefined);
      expect(guard.cacheKey).toHaveBeenCalledWith('heart attack');
      expect(result.query).toBe('heart attack');
    });
  });
});
