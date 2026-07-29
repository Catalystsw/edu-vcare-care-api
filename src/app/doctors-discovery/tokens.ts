// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the repo
// is mid-parallel-build; `registerDoctorsDiscovery` (register.ts) binds these into the container
// and the central container reconciler calls it. Symbols avoid string collisions.
export const DOCTORS_DISCOVERY_TOKENS = {
  DoctorsDiscoveryService: Symbol.for('DoctorsDiscoveryService'),
  DoctorsDiscoveryController: Symbol.for('DoctorsDiscoveryController'),
} as const;
