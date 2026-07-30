// Module-local DI tokens (CLAUDE.md §8), bound by `registerAi(container)` (register.ts).
// `Symbol.for` avoids string collisions.
//
// NOTE: `TOKENS.LlmClient` lives in lib/di/tokens.ts instead, because the provider seam is
// lib-level infrastructure (exactly like TOKENS.IdentityClient) rather than something this module owns.
//
// BINDING CONSTRAINT (ai spec §13.3): no other module's service may inject AI_SERVICE. The dependency
// edges are one-way — `ai → specialties`, `ai → audit` — and nothing depends on `ai`. Discovery,
// booking, schedules, records, patients, admin, help and internal never call it, which is why a
// provider outage can never affect a Care core path.
export const AI_SERVICE = Symbol.for('AiService');
export const AI_CONTROLLER = Symbol.for('AiController');
export const AI_SPEND_GUARD = Symbol.for('AiSpendGuardService');
