import {XMLParser} from 'fast-xml-parser';
import type {Icd10TabularContext} from '../types';
import {asArray, isRecord, text} from './xml';

// Parser for `icd10cm-tabular-2026.xml` — the HIERARCHY and published clinical synonyms.
//
//   <chapter><name>1</name><desc>… (A00-B99)</desc>
//     <section id="A00-A09"><desc>… (A00-A09)</desc>
//       <diag><name>A00</name><desc>Cholera</desc>
//         <inclusionTerm><note>…</note></inclusionTerm>
//         <diag><name>A00.0</name>…</diag>        <-- nests arbitrarily deep
//
// Chapter/section are inherited by every descendant; `parentCode` is the immediately enclosing
// <diag>. Walking the tree (rather than scraping <diag> elements) is the point: 'I21.9' means
// little alone and a lot as "Ischemic heart diseases, circulatory chapter".
//
// ONLY inclusionTerm notes are harvested. `excludes1/2`, `codeFirst` and `useAdditionalCode`
// describe what a code is NOT, or what must accompany it — embedding an exclusion would pull a code
// TOWARD the concept it excludes, which is exactly backwards.

export interface Icd10TabularEntry extends Icd10TabularContext {
  inclusionTerms: string[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  // Numeric coercion off: '01' is a valid code fragment and must not become a number.
  parseTagValue: false,
  parseAttributeValue: false,
});

export function parseTabular(xml: string): Map<string, Icd10TabularEntry> {
  const out = new Map<string, Icd10TabularEntry>();
  const root = (parser.parse(xml) as Record<string, unknown>)['ICD10CM.tabular'];
  if (!isRecord(root)) throw new Error('icd10 tabular: missing <ICD10CM.tabular> root');

  for (const chapter of asArray(root['chapter'])) {
    if (!isRecord(chapter)) continue;
    const parsedNumber = Number.parseInt(text(chapter['name']) ?? '', 10);

    for (const section of asArray(chapter['section'])) {
      if (!isRecord(section)) continue;
      const context: Icd10TabularContext = {
        chapterNumber: Number.isInteger(parsedNumber) ? parsedNumber : null,
        chapterDesc: text(chapter['desc']),
        sectionId: typeof section['@_id'] === 'string' ? section['@_id'] : null,
        sectionDesc: text(section['desc']),
        parentCode: null,
      };
      for (const diag of asArray(section['diag'])) walkDiag(diag, context, out);
    }
  }

  return out;
}

function walkDiag(node: unknown, context: Icd10TabularContext, out: Map<string, Icd10TabularEntry>): void {
  if (!isRecord(node)) return;
  const code = text(node['name']);
  if (!code) return;

  out.set(code.toUpperCase(), {...context, inclusionTerms: collectNotes(node['inclusionTerm'])});

  // Children see THIS diag as their parent, which is what makes 'I21.9' report 'I21' rather than
  // the section.
  const childContext = {...context, parentCode: code.toUpperCase()};
  for (const child of asArray(node['diag'])) walkDiag(child, childContext, out);
}

// <inclusionTerm> may repeat, and each holds one or more <note>s.
function collectNotes(node: unknown): string[] {
  const notes: string[] = [];
  for (const group of asArray(node)) {
    if (!isRecord(group)) continue;
    for (const note of asArray(group['note'])) {
      const value = text(note);
      if (value) notes.push(value);
    }
  }
  return notes;
}
