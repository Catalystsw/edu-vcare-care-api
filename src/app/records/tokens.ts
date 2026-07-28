// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the repo
// is mid-parallel-build; `registerRecords` (register.ts) binds these into the container and the
// central container reconciler calls it. Symbols avoid string collisions.

// The reusable object-storage presigner (lib/storage) — ADR 0006, spec §6. Bound already by the
// doctors module under the SAME symbol; records re-binds an instance so it never depends on the
// doctors module's boot order. (Symbol.for de-dupes: last registration wins, identical config.)
export const STORAGE_PRESIGNER = Symbol.for('StoragePresigner');

// Records module service + controller.
export const RECORDS_SERVICE = Symbol.for('RecordsService');
export const RECORDS_CONTROLLER = Symbol.for('RecordsController');

// The adapter implementing patients' RecordsPort. `registerRecords` binds this AND rebinds
// patients' RECORDS_PORT (Symbol.for('RECORDS_PORT')) to it — replacing the reconciler's
// "unbound → 501" state so GET /patients/{id}/records begins listing (US5).
export const RECORDS_PORT_ADAPTER = Symbol.for('RecordsPortAdapter');
