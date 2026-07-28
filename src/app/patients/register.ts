import type {DependencyContainer} from 'tsyringe';
import {PATIENT_TOKENS} from './tokens';
import {PatientService} from './service/patient.service';
import {PatientController} from './controller/patient.controller';

// DI registration for the patients module (CLAUDE.md §5.5/§5.6). Called once at boot by the
// reconciler (this repo is mid-parallel-build, so patients wires itself rather than editing
// lib/di/container.ts). It registers ONLY what this module owns.
//
// It deliberately does NOT bind the cross-module ports:
//   • CONSULTATION_RELATIONSHIP_PORT — bound by the `consultations` module (US4).
//   • RECORDS_PORT                   — bound by the `records` module (US5); optional.
// Those must be registered before the first /patients/{id}(/records) request (see WIRING
// MANIFEST). PatientService resolves lazily, so boot order only needs the port bound before use.
export function registerPatients(c: DependencyContainer): void {
  c.registerSingleton<PatientService>(PATIENT_TOKENS.PatientService, PatientService);
  c.registerSingleton<PatientController>(PATIENT_TOKENS.PatientController, PatientController);
}
