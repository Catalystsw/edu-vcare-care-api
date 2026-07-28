import type {DependencyContainer} from 'tsyringe';
import {PATIENT_TOKENS} from '../patients/tokens';
import {ConsultationRelationshipAdapter} from './adapter/consultation-relationship.adapter';
import {ConsultationsController} from './controller/consultations.controller';
import {ConsultationsService} from './service/consultation.service';
import {
  CONSULTATION_RELATIONSHIP_ADAPTER,
  CONSULTATIONS_CONTROLLER,
  CONSULTATIONS_SERVICE,
} from './tokens';

// Deferred DI wiring for the consultations module (CLAUDE.md §5.5/§5.6). The central container
// reconciler calls this once at boot.
//
// PRECONDITIONS (boot order — see the WIRING MANIFEST):
//   • DOCTORS_SERVICE, SCHEDULES_SERVICE, PATIENT_TOKENS.PatientService, TOKENS.IdentityClient,
//     TOKENS.Logger must already be registered — ConsultationsService + the adapter inject them.
//   • This MUST run AFTER registerPatients bound the CONSULTATION_RELATIONSHIP_PORT placeholder,
//     so the rebind below (last registration wins) replaces the deny-all stub with the real query.
export function registerConsultations(c: DependencyContainer): void {
  c.registerSingleton<ConsultationsService>(CONSULTATIONS_SERVICE, ConsultationsService);
  c.registerSingleton<ConsultationsController>(CONSULTATIONS_CONTROLLER, ConsultationsController);

  // The real care-relationship implementation (US4). Bind the adapter, then REBIND patients'
  // CONSULTATION_RELATIONSHIP_PORT to it — replacing the reconciler's temporary deny-all
  // placeholder so a doctor with a genuine consultation can now read the patient's profile/records.
  c.registerSingleton<ConsultationRelationshipAdapter>(
    CONSULTATION_RELATIONSHIP_ADAPTER,
    ConsultationRelationshipAdapter,
  );
  c.register(PATIENT_TOKENS.ConsultationRelationshipPort, {
    useToken: CONSULTATION_RELATIONSHIP_ADAPTER,
  });
}
