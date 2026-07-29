// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the
// repo is mid-parallel-build; `registerDoctors` (register.ts) binds these into the container and
// the central container reconciler calls it. Symbols avoid string collisions.

// The reusable object-storage presigner (lib/storage) — ADR 0006, spec §6.
export const STORAGE_PRESIGNER = Symbol.for('StoragePresigner');

// Doctors module service + controller.
export const DOCTORS_SERVICE = Symbol.for('DoctorsService');
export const DOCTORS_CONTROLLER = Symbol.for('DoctorsController');
