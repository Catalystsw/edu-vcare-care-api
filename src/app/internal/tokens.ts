// Module-local DI tokens (CLAUDE.md §8). Deferred-wiring: this module owns its own token
// namespace and is bound via `registerInternal(container)` (see register.ts); lib/di/tokens.ts
// stays untouched while the repo is built in parallel. Symbols avoid string collisions.
export const INTERNAL_TOKENS = {
  InternalService: Symbol.for('InternalService'),
  InternalController: Symbol.for('InternalController'),
} as const;
