import {validateBody} from '../../../src/lib/validation/validate';
import {SpecialtyQueryDto} from '../../../src/app/specialties/dto/specialty-query.dto';
import {SpecialtyCreateDto} from '../../../src/app/specialties/dto/specialty-create.dto';
import {SpecialtyUpdateDto} from '../../../src/app/specialties/dto/specialty-update.dto';

// Unit: DTO validation is where the sortBy allow-list (rule 6), the slug url-safe pattern
// (rule 1 input-safety), and slug-immutability (rule 2 — whitelist strips it from PATCH) are
// enforced — a 400 is raised (or the field dropped) BEFORE any query runs.

describe('SpecialtyQueryDto (rule 6 — sortBy allow-list)', () => {
  it('accepts an allow-listed sortBy (created_at, name) with a coerced numeric limit', async () => {
    const dto = await validateBody(SpecialtyQueryDto, {sortBy: 'name', sortOrder: 'asc', limit: '50'});
    expect(dto).toMatchObject({sortBy: 'name', sortOrder: 'asc', limit: 50});
  });

  it('rejects a sortBy outside the allow-list with 400 ValidationError', async () => {
    await expect(validateBody(SpecialtyQueryDto, {sortBy: 'description'})).rejects.toMatchObject({
      code: 'ValidationError',
      statusCode: 400,
    });
    await expect(validateBody(SpecialtyQueryDto, {sortBy: 'slug'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
  });

  it('rejects a limit above the max (100) and below the min (1)', async () => {
    await expect(validateBody(SpecialtyQueryDto, {limit: '101'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
    await expect(validateBody(SpecialtyQueryDto, {limit: '0'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
  });

  it('accepts an empty query (all params optional — public catalog default)', async () => {
    await expect(validateBody(SpecialtyQueryDto, {})).resolves.toEqual({});
  });
});

describe('SpecialtyCreateDto (rule 1 — slug shape)', () => {
  it('accepts a valid name + lowercase url-safe slug with an optional description', async () => {
    const dto = await validateBody(SpecialtyCreateDto, {
      name: 'Cardiology',
      slug: 'cardiology',
      description: 'Heart care',
    });
    expect(dto).toMatchObject({name: 'Cardiology', slug: 'cardiology', description: 'Heart care'});
  });

  it('accepts a hyphenated multi-segment slug', async () => {
    const dto = await validateBody(SpecialtyCreateDto, {name: 'General Practice', slug: 'general-practice'});
    expect(dto.slug).toBe('general-practice');
  });

  it('rejects an uppercase / space / underscore / leading-hyphen slug with 400', async () => {
    for (const slug of ['Cardiology', 'general practice', 'general_practice', '-cardiology', 'cardio-']) {
      await expect(validateBody(SpecialtyCreateDto, {name: 'X', slug})).rejects.toMatchObject({
        code: 'ValidationError',
      });
    }
  });

  it('rejects a missing name / empty name and an over-length name (120) or slug (140)', async () => {
    await expect(validateBody(SpecialtyCreateDto, {slug: 'x'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
    await expect(validateBody(SpecialtyCreateDto, {name: '', slug: 'x'})).rejects.toMatchObject({
      code: 'ValidationError',
    });
    await expect(
      validateBody(SpecialtyCreateDto, {name: 'a'.repeat(121), slug: 'x'}),
    ).rejects.toMatchObject({code: 'ValidationError'});
    await expect(
      validateBody(SpecialtyCreateDto, {name: 'X', slug: `${'a'.repeat(141)}`}),
    ).rejects.toMatchObject({code: 'ValidationError'});
  });
});

describe('SpecialtyUpdateDto (rule 2 — slug immutable)', () => {
  it('strips a client-supplied slug (whitelist) — it is never carried into the patch', async () => {
    const dto = await validateBody(SpecialtyUpdateDto, {name: 'New name', slug: 'hacked-slug'});
    expect(dto).toEqual({name: 'New name'});
    expect((dto as Record<string, unknown>).slug).toBeUndefined();
  });

  it('accepts a name-only or description-only partial patch', async () => {
    await expect(validateBody(SpecialtyUpdateDto, {name: 'Renamed'})).resolves.toEqual({name: 'Renamed'});
    await expect(validateBody(SpecialtyUpdateDto, {description: 'd'})).resolves.toEqual({description: 'd'});
  });
});
