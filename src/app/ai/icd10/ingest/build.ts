import {toIngestRow} from '../chunk';
import {toDottedCode} from '../code-pattern';
import type {Icd10IngestRow} from '../types';
import type {Icd10TabularEntry} from './tabular';
import {parseAlphabeticIndex} from './index-file';
import {parseOrderFile} from './order-file';
import {parseTabular} from './tabular';

// Merge the three CDC source files into the rows that get embedded (docs/icd10/spec.md §15.2).
//
// THE ORDER FILE IS AUTHORITATIVE for which codes exist and whether they are billable — it is the
// flat, complete, machine-readable list (98,186 entries) and the only one of the three that carries
// the billable flag. The tabular and index files ENRICH it and can never add or remove a code.
//
// That asymmetry matters: the tabular XML contains ~46,881 <diag> nodes, less than half the order
// file's count, because it nests and abbreviates. Driving the catalog from the tabular would
// silently drop half of ICD-10-CM while looking entirely successful.

export function buildIngestRows(
  orderText: string,
  tabularXml: string,
  indexXml: string,
): Icd10IngestRow[] {
  const codes = parseOrderFile(orderText, toDottedCode);
  const tabular = parseTabular(tabularXml);
  const index = parseAlphabeticIndex(indexXml);

  return codes.map((code) => {
    const own: Icd10TabularEntry | undefined = tabular.get(code.code);
    // MEASURED: 51,305 of 98,186 codes (52%) have NO tabular <diag> node of their own — the tabular
    // expresses 7th-character extensions through <sevenChrDef> templates rather than writing out
    // every combination. The gap is not spread evenly; it is 31,052 S-codes and 9,876 T-codes,
    // i.e. essentially the whole injury chapter. Leaving those chunks with no Chapter or Section
    // line would strip the injury corpus of exactly the context that separates a fracture of the
    // radius from a fracture of the tibia.
    //
    // So hierarchy is inherited from the nearest ANCESTOR that does have a node
    // ('S52.521A' -> 'S52.521' -> 'S52.52' -> 'S52.5' -> 'S52'). Chapter and section are properties
    // of a code's position in the tabular, and every ancestor of a code shares them by
    // construction, so this reconstructs the published value rather than guessing at one.
    const hierarchy = own ?? nearestAncestor(code.code, tabular);
    const indexTerms = index.get(code.code) ?? [];

    return toIngestRow({
      ...code,
      chapterNumber: hierarchy?.chapterNumber ?? null,
      chapterDesc: hierarchy?.chapterDesc ?? null,
      sectionId: hierarchy?.sectionId ?? null,
      sectionDesc: hierarchy?.sectionDesc ?? null,
      // The IMMEDIATE parent, from the tabular when this code has its own node and derived from the
      // code's shape otherwise: 'I21.9' -> 'I21'. Never taken from `hierarchy`, which may be several
      // levels up — reporting 'S52' as the parent of 'S52.521A' would flatten the tree.
      parentCode: own?.parentCode ?? structuralParent(code.code),
      // INCLUSION TERMS ARE NEVER INHERITED. They are clinical synonyms of one SPECIFIC code, so
      // copying a parent's down to a child would assert that 'Myocardial infarction (acute) NOS'
      // describes a child code it does not describe.
      inclusionTerms: own?.inclusionTerms ?? [],
      indexTerms,
    });
  });
}

// Walk up the structural ancestors until a tabular entry is found. Bounded by the code's own
// length (at most ~5 steps), so there is no unbounded loop even on a malformed code.
function nearestAncestor(
  code: string,
  tabular: Map<string, Icd10TabularEntry>,
): Icd10TabularEntry | undefined {
  let current = structuralParent(code);
  while (current !== null) {
    const found = tabular.get(current);
    if (found) return found;
    current = structuralParent(current);
  }
  return undefined;
}

// The parent implied by the code itself: strip one trailing character, and drop a trailing dot.
// 'I21.9' -> 'I21', 'S52.521A' -> 'S52.521', 'I21' -> null (a 3-char code is top-level).
function structuralParent(code: string): string | null {
  if (code.length <= 3) return null;
  const trimmed = code.slice(0, -1);
  return trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
}

export {structuralParent};
