import {validateBody} from '../../../src/lib/validation/validate';
import {HelpArticleQueryDto} from '../../../src/app/help/dto/help-article-query.dto';
import {HelpArticleCreateDto} from '../../../src/app/help/dto/help-article-create.dto';
import {Audience} from '../../../src/app/help/enums';

// Unit: DTO validation is where the sortBy allow-list (rule 6), the audience enum (rule 5),
// and create-shape rules (rule 3) are enforced — a 400 is raised BEFORE any query runs.

describe('HelpArticleQueryDto (rules 5, 6)', () => {
  it('accepts an allow-listed sortBy (created_at, title) with coerced numeric limit', async () => {
    const dto = await validateBody(HelpArticleQueryDto, {
      audience: 'patient',
      category: 'billing',
      sortBy: 'title',
      sortOrder: 'asc',
      limit: '50',
    });
    expect(dto).toMatchObject({audience: Audience.PATIENT, sortBy: 'title', sortOrder: 'asc', limit: 50});
  });

  it('rejects a sortBy outside the allow-list with 400 ValidationError', async () => {
    await expect(validateBody(HelpArticleQueryDto, {sortBy: 'body'})).rejects.toMatchObject({
      code: 'ValidationError',
      statusCode: 400,
    });
  });

  it('rejects an audience outside {patient,doctor} with 400', async () => {
    await expect(validateBody(HelpArticleQueryDto, {audience: 'nurse'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
  });

  it('rejects a limit above the max (100) and below the min (1)', async () => {
    await expect(validateBody(HelpArticleQueryDto, {limit: '101'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
    await expect(validateBody(HelpArticleQueryDto, {limit: '0'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
  });

  it('accepts an empty query (all filters optional)', async () => {
    await expect(validateBody(HelpArticleQueryDto, {})).resolves.toEqual({});
  });
});

describe('HelpArticleCreateDto (rule 3)', () => {
  it('accepts a valid body with an optional isPublished', async () => {
    const dto = await validateBody(HelpArticleCreateDto, {
      title: 'Booking',
      body: 'How to book',
      category: 'appointments',
      audience: 'doctor',
      isPublished: true,
    });
    expect(dto).toMatchObject({title: 'Booking', audience: Audience.DOCTOR, isPublished: true});
  });

  it('accepts a body omitting isPublished (service defaults it to false)', async () => {
    const dto = await validateBody(HelpArticleCreateDto, {
      title: 'Booking',
      body: 'How to book',
      category: 'appointments',
      audience: 'patient',
    });
    expect(dto.isPublished).toBeUndefined();
  });

  it('rejects a missing title / empty body / bad audience with 400', async () => {
    await expect(
      validateBody(HelpArticleCreateDto, {body: 'x', category: 'c', audience: 'patient'}),
    ).rejects.toMatchObject({code: 'ValidationError'});
    await expect(
      validateBody(HelpArticleCreateDto, {title: 't', body: '', category: 'c', audience: 'patient'}),
    ).rejects.toMatchObject({code: 'ValidationError'});
    await expect(
      validateBody(HelpArticleCreateDto, {title: 't', body: 'b', category: 'c', audience: 'nurse'}),
    ).rejects.toMatchObject({code: 'ValidationError'});
  });

  it('rejects a title over 200 chars', async () => {
    await expect(
      validateBody(HelpArticleCreateDto, {
        title: 'a'.repeat(201),
        body: 'b',
        category: 'c',
        audience: 'patient',
      }),
    ).rejects.toMatchObject({code: 'ValidationError'});
  });
});
