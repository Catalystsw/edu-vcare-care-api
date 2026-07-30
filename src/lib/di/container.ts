import {container} from 'tsyringe';
import {TOKENS} from './tokens';
import {Logger} from '../logger/logger';
import {IdentityClient} from '../identity-client/identity-client';
import {LlmClient} from '../llm-client/llm-client';
import {cacheProvider} from '../cache/init';
import {AuditService} from '../../app/audit/service/audit.service';
import {AuditController} from '../../app/audit/controller/audit.controller';
import {registerDoctors} from '../../app/doctors/register';
import {registerPatients} from '../../app/patients/register';
import {registerHelp} from '../../app/help/register';
import {registerSpecialties} from '../../app/specialties/register';
import {registerSchedules} from '../../app/schedules/register';
import {registerAdmin} from '../../app/admin/register';
import {registerConsultations} from '../../app/consultations/register';
import {registerDoctorsDiscovery} from '../../app/doctors-discovery/register';
import {registerRecords} from '../../app/records/register';
import {registerInternal} from '../../app/internal/register';
import {registerAi} from '../../app/ai/register';
import {PATIENT_TOKENS} from '../../app/patients/tokens';
import type {ConsultationRelationshipPort} from '../../app/patients/types';

// Central DI registration (CLAUDE.md §8). Called once at boot from server.ts.
// Module services/controllers register themselves here as they are added.

// Infrastructure
container.registerSingleton<Logger>(TOKENS.Logger, Logger);
container.registerInstance(TOKENS.CacheProvider, cacheProvider);
container.registerSingleton<IdentityClient>(TOKENS.IdentityClient, IdentityClient);
// The OpenAI seam (Phase-2a, ADR 0010). Registering it constructs NOTHING: the SDK client is built
// lazily on the first provider call, so an AI_ENABLED=false deployment never instantiates it and
// never needs a key.
container.registerSingleton<LlmClient>(TOKENS.LlmClient, LlmClient);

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

// Wave-3: internal (S2S surface). Injects DOCTORS_SERVICE + SPECIALTIES_TOKENS.SpecialtiesService
// via services (CLAUDE.md §3); both are registered above, so any order after them is safe.
registerInternal(container);

// ── TEMPORARY cross-module port placeholders ────────────────────────────────────────────────
// `patients` DECLARES two ports it does not own; the owning modules bind them in a later US.
// Until then we bind the safe defaults that keep the app bootable + correct for today.
//
// CONSULTATION_RELATIONSHIP_PORT — PatientService injects this in its constructor, so it MUST be
// bound for the container to resolve. This deny-all default keeps the app bootable and safe; the
// consultations module (registerConsultations, below) REBINDS it to the real adapter, and
// last-registration-wins means the adapter — never this stub — is what resolves at runtime.
const noConsultationRelationship: ConsultationRelationshipPort = {
  async hasRelationship(): Promise<boolean> {
    return false;
  },
};
container.registerInstance<ConsultationRelationshipPort>(
  PATIENT_TOKENS.ConsultationRelationshipPort,
  noConsultationRelationship,
);

// Wave-3: consultations (US4). MUST run AFTER the deny-all placeholder above so its rebind of
// PATIENT_TOKENS.ConsultationRelationshipPort → ConsultationRelationshipAdapter wins (last
// registration wins). Injects DOCTORS_SERVICE, SCHEDULES_SERVICE, PatientService, IdentityClient,
// Logger — all registered above.
registerConsultations(container);

// Wave-4: doctors-discovery (public search/detail/slots). DoctorsDiscoveryService injects
// DOCTORS_SERVICE, SCHEDULES_SERVICE, CONSULTATIONS_SERVICE, SPECIALTIES_TOKENS.SpecialtiesService
// and IdentityClient — all registered above — so this runs AFTER registerConsultations.
registerDoctorsDiscovery(container);

// Wave-4: records (US5). MUST run AFTER registerConsultations, registerDoctors, and the
// AuditService registration (line 28) — RecordsService injects CONSULTATIONS_SERVICE,
// DOCTORS_SERVICE and TOKENS.AuditService. It binds RECORDS_PORT_ADAPTER and REBINDS patients'
// RecordsPort → RecordsPortAdapter (last registration wins), replacing the unbound "→ 501" state
// so GET /patients/{id}/records lists instead of returning RecordsListingNotImplemented.
registerRecords(container);

// Phase-2a: ai (LLM complaint parsing, ADR 0010). MUST run AFTER registerSpecialties (AiService
// injects SpecialtiesService for the slug allow-list + prompt catalog), after the AuditService
// registration (audit composes into its transaction), and after TOKENS.LlmClient above.
//
// This is the LAST edge in the graph on purpose: nothing registered before it may inject AI_SERVICE.
// The dependency direction is one-way (`ai → specialties`, `ai → audit`), so no Care core path can
// ever gain a dependency on the LLM (ai spec §13.3). Registering it constructs nothing — the OpenAI
// SDK client is built lazily on the first provider call.
registerAi(container);

export {container};
