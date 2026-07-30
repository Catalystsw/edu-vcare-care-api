// The output JSON Schema constant for Structured Outputs (ai spec §5.5).
//
// `strict: true` requires `additionalProperties: false` and EVERY property listed in `required`;
// optional values are expressed as nullable unions rather than omitted keys.
//
// Hand-written on purpose: `zod` stays env-only in this repo (CLAUDE.md §2), so there is no
// `responses.parse` and no `zodTextFormat` here — a schema constant plus the class-validator output
// DTO (dto/complaint-parse-output.dto.ts) instead.
//
// PROVIDER KEYWORD SUPPORT: Structured Outputs accepts a subset of JSON Schema. Every bound below is
// ALSO enforced server-side by the output DTO, which is the real guarantee. If the provider rejects a
// keyword at request time (400 invalid_schema — surfaced as LlmMisconfigured with an error-level ops
// log), prune that keyword from this constant: the DTO bounds stay unchanged and nothing else moves.
//
// The bounds exist so that a schema-VALID but abusive output still cannot bloat storage or the
// response: <=10 symptoms of <=80 chars, durationDays 0..3650, a closed urgency enum, and a slug
// capped at 140 chars matching the same lowercase url-safe pattern the specialty catalog enforces.
export const COMPLAINT_PARSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['symptoms', 'durationDays', 'urgency', 'suggestedSpecialtySlug', 'redFlag'],
  properties: {
    symptoms: {
      type: 'array',
      minItems: 0,
      maxItems: 10,
      items: {type: 'string', minLength: 1, maxLength: 80},
    },
    durationDays: {type: ['integer', 'null'], minimum: 0, maximum: 3650},
    urgency: {type: 'string', enum: ['routine', 'soon', 'urgent', 'emergency']},
    suggestedSpecialtySlug: {
      type: ['string', 'null'],
      maxLength: 140,
      pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
    },
    redFlag: {type: 'boolean'},
  },
} as const;

// The `text.format.name` sent with the schema.
export const COMPLAINT_PARSE_SCHEMA_NAME = 'complaint_parse';
