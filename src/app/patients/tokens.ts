// Patients-module DI tokens (CLAUDE.md §8). Kept in the module (not lib/di/tokens.ts) while the
// repo is mid-parallel-build: the reconciler wires these at boot. Symbols avoid string
// collisions; names match the injected type / port.
export const PATIENT_TOKENS = {
  // Owned by this module — registered by `registerPatients` (register.ts).
  PatientService: Symbol.for('PatientService'),
  PatientController: Symbol.for('PatientController'),

  // Cross-module ports — patients depends on the token; the OWNING module binds the impl.
  // BOUND BY THE `consultations` MODULE (US4). registerPatients does NOT bind this.
  ConsultationRelationshipPort: Symbol.for('CONSULTATION_RELATIONSHIP_PORT'),
  // BOUND BY THE `records` MODULE (US5). Optional — the /records route returns 501 until bound.
  RecordsPort: Symbol.for('RECORDS_PORT'),
} as const;
