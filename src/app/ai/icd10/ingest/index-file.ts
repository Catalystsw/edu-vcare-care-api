import {XMLParser} from 'fast-xml-parser';
import {asArray, isRecord, text} from './xml';

// Parser for `icd10cm-index-2026.xml` — the ALPHABETIC INDEX, reversed into code → phrasings.
//
//   <mainTerm><title>Infarct, infarction</title>
//     <term level="1"><title>myocardium, myocardial</title><code>I21.9</code></term>
//
// The index is written for a human looking a term UP, so meaning accumulates down the nesting: the
// code hangs off the leaf, but the phrase is the whole trail. We join ancestor titles — 'Infarct,
// infarction, myocardium, myocardial' — because the leaf alone is nearly contentless.
//
// <see>/<seeAlso> are skipped: they are navigation pointers to another entry, not descriptions of
// this code, and following them attaches one code's phrasing to another's.
//
// MEASURED: only 20,267 of 98,186 codes get any trail (~21%) — the source's shape, not a bug, and
// part of why the chunk template omits empty synonym lines. It never supplies LAY language:
// 'heart attack' appears zero times in this file (ADR 0014).

const parser = new XMLParser({ignoreAttributes: true, trimValues: true, parseTagValue: false});

// A few high-traffic codes carry dozens of trails; unbounded they would dominate their own chunks.
const MAX_TRAILS_PER_CODE = 12;

export function parseAlphabeticIndex(xml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const root = (parser.parse(xml) as Record<string, unknown>)['ICD10CM.index'];
  if (!isRecord(root)) throw new Error('icd10 index: missing <ICD10CM.index> root');

  for (const letter of asArray(root['letter'])) {
    if (!isRecord(letter)) continue;
    for (const mainTerm of asArray(letter['mainTerm'])) walkTerm(mainTerm, [], out);
  }
  return out;
}

function walkTerm(node: unknown, trail: string[], out: Map<string, string[]>): void {
  if (!isRecord(node)) return;
  const title = text(node['title']);
  const nextTrail = title ? [...trail, title] : trail;
  const phrase = nextTrail.join(', ');

  if (phrase.length > 0) {
    for (const rawCode of asArray(node['code'])) {
      const code = text(rawCode);
      if (!code) continue;
      // Index codes may carry a trailing '-' meaning "needs more characters" ('I10.-'); the stem is
      // still the right thing to attach the phrasing to. The DOT must be stripped with it —
      // otherwise the key is 'I10.', which matches no `icd10_codes.code` and silently drops the
      // phrasing for every incomplete-code entry in the index.
      const normalized = code.replace(/[-.]+$/, '').toUpperCase();
      if (normalized.length < 3) continue;

      const existing = out.get(normalized);
      if (!existing) out.set(normalized, [phrase]);
      else if (existing.length < MAX_TRAILS_PER_CODE && !existing.includes(phrase)) existing.push(phrase);
    }
  }

  for (const child of asArray(node['term'])) walkTerm(child, nextTrail, out);
}

export {MAX_TRAILS_PER_CODE};
