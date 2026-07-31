import {buildIngestRows, structuralParent} from '../../../src/app/ai/icd10/ingest/build';
import {parseAlphabeticIndex} from '../../../src/app/ai/icd10/ingest/index-file';
import {parseOrderFile} from '../../../src/app/ai/icd10/ingest/order-file';
import {parseTabular} from '../../../src/app/ai/icd10/ingest/tabular';
import {toDottedCode} from '../../../src/app/ai/icd10/code-pattern';

// Unit: the three CDC source parsers (icd10 spec §15.2). SMALL INLINE FIXTURES only — never the
// real 9.7 MB files and never the network.

// Fixed-width, matching the real layout: code at 6-12, billable at 14, short desc at 16-75,
// long desc from 77.
const orderLine = (order: string, code: string, billable: '0' | '1', short: string, long: string): string =>
  `${order} ${code.padEnd(7)} ${billable} ${short.padEnd(60)} ${long}`;

const ORDER_FIXTURE = [
  orderLine('00001', 'A00', '0', 'Cholera', 'Cholera'),
  orderLine('00002', 'A000', '1', 'Cholera due to Vibrio cholerae 01', 'Cholera due to Vibrio cholerae 01, biovar cholerae'),
  orderLine('00003', 'I219', '1', 'AMI unspecified', 'Acute myocardial infarction, unspecified'),
].join('\n');

describe('parseOrderFile — the authoritative code list', () => {
  it('should parse code, billability and both descriptions from fixed columns', () => {
    const rows = parseOrderFile(ORDER_FIXTURE, toDottedCode);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({
      code: 'A00.0',
      codeDotless: 'A000',
      isBillable: true,
      shortDescription: 'Cholera due to Vibrio cholerae 01',
      description: 'Cholera due to Vibrio cholerae 01, biovar cholerae',
    });
  });

  it('should mark a category header as non-billable', () => {
    expect(parseOrderFile(ORDER_FIXTURE, toDottedCode)[0]).toMatchObject({code: 'A00', isBillable: false});
  });

  // Descriptions contain runs of spaces and the short field is space-padded, so a whitespace split
  // would mangle them while still looking plausible.
  it('should preserve descriptions containing multiple spaces and commas', () => {
    const rows = parseOrderFile(ORDER_FIXTURE, toDottedCode);
    expect(rows[2].description).toBe('Acute myocardial infarction, unspecified');
  });

  it('should skip blank lines and a trailing newline', () => {
    expect(parseOrderFile(`${ORDER_FIXTURE}\n\n`, toDottedCode)).toHaveLength(3);
  });

  // Throwing beats guessing: a failed run is loud, a half-parsed medical catalog is not.
  it('should throw rather than half-parse when the layout changes', () => {
    expect(() => parseOrderFile('00001 A00 0 Cholera', toDottedCode)).toThrow(/fixed-width/);
  });

  it('should throw on an unexpected billable flag', () => {
    const bad = orderLine('00001', 'A00', '0', 'x', 'y').split('');
    bad[14] = 'X';
    expect(() => parseOrderFile(bad.join(''), toDottedCode)).toThrow(/billable flag/);
  });
});

const TABULAR_FIXTURE = `<?xml version="1.0"?>
<ICD10CM.tabular>
  <chapter>
    <name>9</name><desc>Diseases of the circulatory system (I00-I99)</desc>
    <section id="I20-I25">
      <desc>Ischemic heart diseases (I20-I25)</desc>
      <diag>
        <name>I21</name><desc>Acute myocardial infarction</desc>
        <excludes1><note>myocardial infarction specified as chronic</note></excludes1>
        <diag>
          <name>I21.9</name><desc>Acute myocardial infarction, unspecified</desc>
          <inclusionTerm><note>Myocardial infarction (acute) NOS</note></inclusionTerm>
        </diag>
      </diag>
    </section>
  </chapter>
</ICD10CM.tabular>`;

describe('parseTabular — hierarchy and clinical synonyms', () => {
  const parsed = parseTabular(TABULAR_FIXTURE);

  it('should inherit chapter and section down into nested diags', () => {
    expect(parsed.get('I21.9')).toMatchObject({
      chapterNumber: 9,
      chapterDesc: 'Diseases of the circulatory system (I00-I99)',
      sectionId: 'I20-I25',
      sectionDesc: 'Ischemic heart diseases (I20-I25)',
    });
  });

  it('should set parentCode to the immediately enclosing diag, not the section', () => {
    expect(parsed.get('I21.9')?.parentCode).toBe('I21');
    expect(parsed.get('I21')?.parentCode).toBeNull();
  });

  it('should harvest inclusionTerm notes', () => {
    expect(parsed.get('I21.9')?.inclusionTerms).toEqual(['Myocardial infarction (acute) NOS']);
  });

  // Embedding an exclusion would pull a code TOWARD the concept it excludes — exactly backwards.
  it('should NOT harvest excludes/codeFirst notes', () => {
    expect(parsed.get('I21')?.inclusionTerms).toEqual([]);
  });

  it('should throw on a missing root rather than return an empty map', () => {
    expect(() => parseTabular('<nope/>')).toThrow(/ICD10CM.tabular/);
  });
});

const INDEX_FIXTURE = `<?xml version="1.0"?>
<ICD10CM.index>
  <letter><title>I</title>
    <mainTerm>
      <title>Infarct, infarction</title>
      <term level="1">
        <title>myocardium, myocardial</title><code>I21.9</code>
        <term level="2"><title>type 1</title><code>I21.9</code></term>
      </term>
      <term level="1"><title>brain</title><see>Infarct, cerebral</see></term>
    </mainTerm>
    <mainTerm><title>Hypertension</title><code>I10.-</code></mainTerm>
  </letter>
</ICD10CM.index>`;

describe('parseAlphabeticIndex — the reverse map', () => {
  const parsed = parseAlphabeticIndex(INDEX_FIXTURE);

  // The leaf title alone ('myocardium, myocardial') is nearly contentless; the trail carries it.
  it('should join the ancestor title trail rather than storing the leaf alone', () => {
    expect(parsed.get('I21.9')).toEqual([
      'Infarct, infarction, myocardium, myocardial',
      'Infarct, infarction, myocardium, myocardial, type 1',
    ]);
  });

  it('should strip a trailing dash so the stem is what carries the phrasing', () => {
    expect(parsed.get('I10')).toEqual(['Hypertension']);
  });

  // <see> is a navigation pointer, not a description of this code.
  it('should skip see/seeAlso cross-references', () => {
    expect([...parsed.keys()]).toEqual(['I21.9', 'I10']);
  });

  // This is the measured, load-bearing limitation behind ADR 0014.
  it('should not invent lay synonyms that the source does not contain', () => {
    expect(JSON.stringify([...parsed.values()])).not.toMatch(/heart attack/i);
  });
});

describe('structuralParent', () => {
  it.each([
    ['I21.9', 'I21'],
    ['S52.521A', 'S52.521'],
    ['I21', null],
    ['A00.0', 'A00'],
  ])('should derive the parent of %s as %p', (code, expected) => {
    expect(structuralParent(code)).toBe(expected);
  });
});

describe('buildIngestRows — merging the three sources', () => {
  const rows = buildIngestRows(ORDER_FIXTURE, TABULAR_FIXTURE, INDEX_FIXTURE);
  const byCode = new Map(rows.map((r) => [r.code, r]));

  // The order file has 98,186 entries against the tabular's ~46,881 <diag> nodes; driving the
  // catalog from the tabular would silently drop half of ICD-10-CM.
  it('should keep every order-file code, including ones absent from the tabular', () => {
    expect(rows).toHaveLength(3);
    expect(byCode.has('A00.0')).toBe(true);
  });

  it('should enrich a code that has a tabular node', () => {
    expect(byCode.get('I21.9')).toMatchObject({
      chapterNumber: 9,
      sectionId: 'I20-I25',
      parentCode: 'I21',
      inclusionTerms: ['Myocardial infarction (acute) NOS'],
      indexTerms: ['Infarct, infarction, myocardium, myocardial', 'Infarct, infarction, myocardium, myocardial, type 1'],
    });
  });

  // 52% of real codes have no <diag> node of their own — almost the entire injury chapter — so
  // without ancestor inheritance their chunks would lose all hierarchy context.
  it('should inherit hierarchy from the nearest ancestor when a code has no tabular node', () => {
    const orphan = orderLine('00004', 'I21901', '1', 'deep child', 'A deeply nested variant');
    const [row] = buildIngestRows(orphan, TABULAR_FIXTURE, INDEX_FIXTURE);
    expect(row).toMatchObject({
      code: 'I21.901',
      chapterNumber: 9,
      sectionId: 'I20-I25',
      // The IMMEDIATE structural parent, never the ancestor the hierarchy came from.
      parentCode: 'I21.90',
    });
  });

  // They are synonyms of one SPECIFIC code; copying a parent's down would assert something false.
  it('should NOT inherit inclusion terms from an ancestor', () => {
    const orphan = orderLine('00004', 'I21901', '1', 'deep child', 'A deeply nested variant');
    expect(buildIngestRows(orphan, TABULAR_FIXTURE, INDEX_FIXTURE)[0].inclusionTerms).toEqual([]);
  });

  it('should produce a chunk and fingerprint for every row', () => {
    for (const row of rows) {
      // The chunk is clinical text only — it opens with the description, never a `Code:` label
      // (icd10 spec §3.4).
      expect(row.chunkText.startsWith(row.description)).toBe(true);
      expect(row.chunkText).not.toContain('Code:');
      expect(row.chunkSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
