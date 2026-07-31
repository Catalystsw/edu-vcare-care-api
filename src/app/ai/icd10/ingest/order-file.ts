import type {Icd10ParsedCode} from '../types';

// Parser for the CDC `icd10cm-order-2026.txt` — the AUTHORITATIVE code list (98,186 entries).
// FIXED WIDTH, verified against the real FY2026 file:
//
//   cols  6-12  code, dotless, space-padded    'A000   '
//   col   14    billable flag                  '0' | '1'   (74,719 ones / 23,467 zeros)
//   cols 16-75  short description
//   cols 77+    long description
//
// Fixed-width rather than whitespace-splitting: descriptions contain runs of spaces and the short
// description is space-padded, so any split(/\s+/) parse mangles ~1 line in 5 while still
// producing plausible-looking output.
const CODE = [6, 13] as const;
const BILLABLE_COL = 14;
const SHORT_DESC = [16, 76] as const;
const LONG_DESC_START = 77;

export function parseOrderFile(contents: string, toDotted: (dotless: string) => string): Icd10ParsedCode[] {
  const out: Icd10ParsedCode[] = [];

  for (const rawLine of contents.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim().length === 0) continue;
    // A line too short to hold a long description means the layout changed. Throwing beats
    // guessing: a failed run is loud, a half-parsed catalog is not.
    if (line.length < LONG_DESC_START) {
      throw new Error(`icd10 order file: line shorter than the fixed-width layout (${line.length} chars)`);
    }

    const codeDotless = line.slice(CODE[0], CODE[1]).trim().toUpperCase();
    const billableFlag = line[BILLABLE_COL];
    const shortDescription = line.slice(SHORT_DESC[0], SHORT_DESC[1]).trim();
    const description = line.slice(LONG_DESC_START).trim();

    if (codeDotless.length < 3) throw new Error(`icd10 order file: bad code column '${codeDotless}'`);
    if (billableFlag !== '0' && billableFlag !== '1') {
      throw new Error(`icd10 order file: bad billable flag for ${codeDotless}`);
    }
    if (description.length === 0) throw new Error(`icd10 order file: empty description for ${codeDotless}`);

    out.push({
      code: toDotted(codeDotless),
      codeDotless,
      description,
      // A 60-char abbreviation ('Sltr-haris Type I physl fx…') for legacy billing displays. Kept
      // for the API response but NOT embedded: the truncation is noise in vector space.
      shortDescription: shortDescription || null,
      isBillable: billableFlag === '1',
      chapterNumber: null,
      chapterDesc: null,
      sectionId: null,
      sectionDesc: null,
      parentCode: null,
      inclusionTerms: [],
      indexTerms: [],
    });
  }

  return out;
}
