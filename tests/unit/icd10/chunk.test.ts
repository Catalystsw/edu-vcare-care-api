import {buildChunkText, chunkSha256, toIngestRow} from '../../../src/app/ai/icd10/chunk';
import type {Icd10ParsedCode} from '../../../src/app/ai/icd10/types';

// Unit: the chunk template (icd10 spec §3). Pure — no mocks, no provider, no DB.

const base: Icd10ParsedCode = {
  code: 'I21.9',
  codeDotless: 'I219',
  description: 'Acute myocardial infarction, unspecified',
  shortDescription: 'AMI unspecified',
  isBillable: true,
  chapterNumber: 9,
  chapterDesc: 'Diseases of the circulatory system (I00-I99)',
  sectionId: 'I20-I25',
  sectionDesc: 'Ischemic heart diseases (I20-I25)',
  parentCode: 'I21',
  inclusionTerms: ['Myocardial infarction (acute) NOS'],
  indexTerms: ['Infarct, infarction, myocardium, myocardial'],
};

const make = (patch: Partial<Icd10ParsedCode> = {}): Icd10ParsedCode => ({...base, ...patch});

describe('buildChunkText — the ICD-10 chunk template (icd10 spec §3)', () => {
  // MEASURED: labels + chapter/section/billability are identical across whole families of codes,
  // so they pulled every chunk toward a shared centroid. Removing them moved top-5 from 4/8 to 6/8
  // on a lay-phrase eval over the full billable circulatory chapter (icd10 spec §3.4).
  it('should embed clinical text ONLY — description then published synonyms', () => {
    expect(buildChunkText(base)).toBe(
      'Acute myocardial infarction, unspecified. ' +
        'Myocardial infarction (acute) NOS. ' +
        'Infarct, infarction, myocardium, myocardial',
    );
  });

  it.each([['Code:'], ['Diagnosis:'], ['Chapter:'], ['Section:'], ['Parent category:'], ['Billable:']])(
    'should never emit the %s label into the embedded text',
    (label) => {
      expect(buildChunkText(base)).not.toContain(label);
    },
  );

  // The metadata is not lost — it lives in columns and is returned by the API. It is only kept out
  // of the vector.
  it('should not embed the code, chapter, section or billability values', () => {
    const text = buildChunkText(base);
    expect(text).not.toContain('I21.9');
    expect(text).not.toContain('circulatory');
    expect(text).not.toContain('Ischemic heart diseases');
    expect(text).not.toMatch(/\byes\b/);
  });

  it('should fall back to the description alone when a code has no synonyms', () => {
    expect(buildChunkText(make({inclusionTerms: [], indexTerms: []}))).toBe(
      'Acute myocardial infarction, unspecified',
    );
  });

  it('should be unaffected by hierarchy fields, which are no longer embedded', () => {
    expect(buildChunkText(make({chapterDesc: null, sectionDesc: null, parentCode: null}))).toBe(
      buildChunkText(base),
    );
  });

  it('should de-duplicate synonyms case-insensitively, keeping first-seen order and casing', () => {
    const text = buildChunkText(make({inclusionTerms: ['Heart Attack', 'heart attack', 'Cardiac arrest'], indexTerms: []}));
    expect(text).toBe('Acute myocardial infarction, unspecified. Heart Attack. Cardiac arrest');
  });

  it('should collapse whitespace and drop empty synonym entries', () => {
    const text = buildChunkText(make({inclusionTerms: [], indexTerms: ['  Infarct,   myocardium ', '', '   ']}));
    expect(text).toBe('Acute myocardial infarction, unspecified. Infarct, myocardium');
  });

  it('should cap the synonym tail so one row cannot dominate with an oversized chunk', () => {
    const many = Array.from({length: 30}, (_, i) => `term-${i}`);
    const text = buildChunkText(make({inclusionTerms: many, indexTerms: []}));
    // 8 inclusion terms survive; the deduped index list is capped at 6 separately.
    expect(text).toContain('term-7');
    expect(text).not.toContain('term-8');
  });
});

describe('chunkSha256 — the resumability key (icd10 spec §15)', () => {
  it('should be lower-case hex of length 64, matching the DB CHECK', () => {
    expect(chunkSha256('anything')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('should be stable for identical input, so an unchanged row is never re-embedded', () => {
    expect(chunkSha256(buildChunkText(base))).toBe(chunkSha256(buildChunkText(make())));
  });

  it('should change when any chunked field changes, so a re-run re-embeds that row', () => {
    expect(chunkSha256(buildChunkText(base))).not.toBe(
      chunkSha256(buildChunkText(make({description: 'Something else'}))),
    );
  });

  // shortDescription is deliberately NOT embedded (it is a 60-char billing abbreviation), so
  // changing it must not trigger a paid re-embed.
  it('should NOT change when a non-chunked field changes', () => {
    expect(chunkSha256(buildChunkText(base))).toBe(
      chunkSha256(buildChunkText(make({shortDescription: 'different'}))),
    );
  });
});

describe('toIngestRow', () => {
  it('should attach the chunk text and its fingerprint to the parsed entry', () => {
    const row = toIngestRow(base);
    expect(row.code).toBe('I21.9');
    expect(row.chunkText).toBe(buildChunkText(base));
    expect(row.chunkSha256).toBe(chunkSha256(row.chunkText));
  });
});
