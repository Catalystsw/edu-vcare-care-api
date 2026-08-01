// icd10 sub-module DI tokens (CLAUDE.md §8), bound by `registerIcd10(container)` (register.ts).
//
// NOTE: `TOKENS.EmbeddingsClient` lives in lib/di/tokens.ts instead, because the provider seam is
// lib-level infrastructure (exactly like TOKENS.LlmClient and TOKENS.IdentityClient) rather than
// something this sub-module owns.
//
// BINDING CONSTRAINT (ADR 0010, carried forward by ADR 0013): no other module's service may inject
// any of these. The dependency edge stays one-way — nothing depends on `ai`, and `records` in
// particular does NOT call ICD-10 search. Results are advisory and the assigned doctor types the
// code by hand (CLAUDE.md §13.14), so a provider outage can never affect a clinical write path.
// The existing architectural test enforces it.
export const ICD10_SEARCH_SERVICE = Symbol.for('Icd10SearchService');
export const ICD10_CONTROLLER = Symbol.for('Icd10Controller');
export const ICD10_SPEND_GUARD = Symbol.for('Icd10SpendGuardService');
// Phase-2c RAG layer. Injects the SEARCH service (retrieval) plus the chat seam — the only place in
// the sub-module that touches TOKENS.LlmClient.
export const ICD10_ASK_SERVICE = Symbol.for('Icd10AskService');
