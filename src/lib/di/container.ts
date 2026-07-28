import {container} from 'tsyringe';
import {TOKENS} from './tokens';
import {Logger} from '../logger/logger';
import {IdentityClient} from '../identity-client/identity-client';
import {cacheProvider} from '../cache/init';
import {AuditService} from '../../app/audit/service/audit.service';
import {AuditController} from '../../app/audit/controller/audit.controller';
import {registerDoctors} from '../../app/doctors/register';
import {registerPatients} from '../../app/patients/register';
import {registerHelp} from '../../app/help/register';
import {registerSpecialties} from '../../app/specialties/register';
import {registerSchedules} from '../../app/schedules/register';
import {registerAdmin} from '../../app/admin/register';
import {PATIENT_TOKENS} from '../../app/patients/tokens';
import type {ConsultationRelationshipPort} from '../../app/patients/types';

// Central DI registration (CLAUDE.md §8). Called once at boot from server.ts.
// Module services/controllers register themselves here as they are added.

// Infrastructure
container.registerSingleton<Logger>(TOKENS.Logger, Logger);
container.registerInstance(TOKENS.CacheProvider, cacheProvider);
container.registerSingleton<IdentityClient>(TOKENS.IdentityClient, IdentityClient);

// audit module (CLAUDE.md §5.5/§5.6 — service + controller registered at boot).
container.registerSingleton<AuditService>(TOKENS.AuditService, AuditService);
container.registerSingleton<AuditController>(TOKENS.AuditController, AuditController);

// Wave-1 modules — each owns a deferred-wiring register fn (CLAUDE.md §5.5/§5.6). These bind
// only what each module owns; they run here (before any module routes.ts is imported) so
// lazily/eagerly resolved controllers always find their dependencies.
registerDoctors(container);
registerPatients(container);
registerHelp(container);

// Wave-2 modules (deferred-wiring). Ordering constraints:
//  - registerSpecialties: no inter-module DI dependency — any order.
//  - registerSchedules: injects DoctorsService → MUST run AFTER registerDoctors.
//  - registerAdmin: injects DoctorsService, AuditService, IdentityClient → MUST run AFTER
//    registerDoctors and the infrastructure registrations above.
registerSpecialties(container);
registerSchedules(container);
registerAdmin(container);

// ── TEMPORARY cross-module port placeholders ────────────────────────────────────────────────
// `patients` DECLARES two ports it does not own; the owning modules bind them in a later US.
// Until then we bind the safe defaults that keep the app bootable + correct for today.
//
// CONSULTATION_RELATIONSHIP_PORT — PatientService injects this in its constructor, so it MUST be
// bound for the container to resolve. No consultations exist yet, so `hasRelationship` is always
// false: a doctor can never yet read another user's profile/records (correct deny-by-default).
// TODO(US4): replaced by the consultations module's real relationship query.
const noConsultationRelationship: ConsultationRelationshipPort = {
  async hasRelationship(): Promise<boolean> {
    return false;
  },
};
container.registerInstance<ConsultationRelationshipPort>(
  PATIENT_TOKENS.ConsultationRelationshipPort,
  noConsultationRelationship,
);

// RECORDS_PORT — intentionally LEFT UNBOUND. PatientController checks `isRegistered(RecordsPort)`
// and returns 501 RecordsListingNotImplemented for GET /patients/{id}/records until it is bound.
// TODO(US5): the records module binds PATIENT_TOKENS.RecordsPort; do not bind a stub here.

export {container};
