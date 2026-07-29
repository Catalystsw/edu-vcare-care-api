// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the
// repo is mid-parallel-build; `registerAdmin` (register.ts) binds these into the container and
// the central container reconciler calls it. Symbols avoid string collisions.

// Admin module service + controller (verification & suspension desk, US2).
export const ADMIN_SERVICE = Symbol.for('AdminService');
export const ADMIN_CONTROLLER = Symbol.for('AdminController');
