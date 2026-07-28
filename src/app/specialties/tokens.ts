// Module-local DI tokens (CLAUDE.md §8). Deferred-wiring: this module owns its own token
// namespace and is registered via `registerSpecialties(container)` (see register.ts), keeping
// lib/di/tokens.ts untouched while the repo is built in parallel. Symbols avoid string collisions.
export const SPECIALTIES_TOKENS = {
  SpecialtiesService: Symbol.for('SpecialtiesService'),
  SpecialtiesController: Symbol.for('SpecialtiesController'),
} as const;
