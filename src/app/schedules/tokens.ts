// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the repo
// is mid-parallel-build; `registerSchedules` (register.ts) binds these into the container and the
// central container reconciler calls it. Symbols avoid string collisions.
export const SCHEDULES_SERVICE = Symbol.for('ScheduleService');
export const SCHEDULES_CONTROLLER = Symbol.for('SchedulesController');
