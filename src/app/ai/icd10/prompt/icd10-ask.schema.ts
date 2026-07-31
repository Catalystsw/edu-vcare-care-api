// The Structured-Outputs JSON Schema for the ICD-10 RAG answer (docs/icd10/spec.md §5b.2).
//
// `strict: true` requires `additionalProperties: false` and EVERY property in `required`; optional
// values are nullable unions rather than omitted keys.
//
// The bounds here are a first line of defence only. The REAL guarantee is the service's post-check:
// the schema can force `recommendedCode` to look like a code, but only the service can confirm it is
// one of the codes we actually retrieved (spec §5b.3). A schema-valid answer naming a hallucinated
// code is exactly the failure this feature exists to prevent.
export const ICD10_ASK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'answer',
    'recommendedCode',
    'confidence',
    'reasoning',
    'clarifyingQuestion',
    'noneFit',
    'citedCodes',
  ],
  properties: {
    // Plain prose for the doctor. Bounded so a runaway generation cannot bloat the response.
    answer: {type: 'string', minLength: 1, maxLength: 400},
    // Nullable: "no candidate fits" and "I need one more detail first" are both legitimate answers,
    // and forcing a non-null pick is how a wrong code ends up on a record.
    recommendedCode: {type: ['string', 'null'], maxLength: 8},
    confidence: {type: 'string', enum: ['high', 'medium', 'low']},
    // Why this candidate beat the runners-up — the sentence that shows the model reranked rather
    // than echoing the top search score.
    reasoning: {type: 'string', minLength: 1, maxLength: 200},
    clarifyingQuestion: {type: ['string', 'null'], maxLength: 160},
    noneFit: {type: 'boolean'},
    // Every code the answer refers to. The service checks each one against the retrieved set, so a
    // fabricated citation is caught rather than displayed.
    citedCodes: {
      type: 'array',
      minItems: 0,
      maxItems: 8,
      items: {type: 'string', maxLength: 8},
    },
  },
} as const;

export const ICD10_ASK_SCHEMA_NAME = 'icd10_ask';
