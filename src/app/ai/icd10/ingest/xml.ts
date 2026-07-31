// Shared helpers for the two CDC XML parsers.
//
// `fast-xml-parser` is the one added dependency (ADR 0013): the sources are 9.7 MB of arbitrarily
// nested XML, and hand-rolling a nested parser is the error-prone option. It is zero-dependency and
// confined to the ingest path.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The parser collapses a single repeated element to a scalar and a repeated one to an array. Every
// caller wants "however many there are", so normalizing once removes the bug class where an element
// with exactly one child is silently skipped.
export function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

// Element text, whether the parser produced a bare string or an object with a `#text` node (which
// it does whenever the element also carries attributes or nested markup).
export function text(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : isRecord(value) && typeof value['#text'] === 'string' ? value['#text'] : null;
  if (raw === null) return null;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  return trimmed.length > 0 ? trimmed : null;
}
