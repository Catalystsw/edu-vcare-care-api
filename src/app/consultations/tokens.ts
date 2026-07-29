// Module-local DI tokens (CLAUDE.md §8). Defined here (not in lib/di/tokens.ts) because the repo
// is mid-parallel-build; `registerConsultations` (register.ts) binds these into the container and
// the central container reconciler calls it. Symbols avoid string collisions.
export const CONSULTATIONS_SERVICE = Symbol.for('ConsultationsService');
export const CONSULTATIONS_CONTROLLER = Symbol.for('ConsultationsController');

// The adapter implementing patients' ConsultationRelationshipPort. `registerConsultations` binds
// this AND rebinds patients' CONSULTATION_RELATIONSHIP_PORT (Symbol.for('CONSULTATION_RELATIONSHIP_PORT'))
// to it, replacing the reconciler's placeholder (US4 → the real care-relationship query).
export const CONSULTATION_RELATIONSHIP_ADAPTER = Symbol.for('ConsultationRelationshipAdapter');
