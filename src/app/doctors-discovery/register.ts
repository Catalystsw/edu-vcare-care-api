import type {DependencyContainer} from 'tsyringe';
import {DoctorsDiscoveryController} from './controller/doctors-discovery.controller';
import {DoctorsDiscoveryService} from './service/doctors-discovery.service';
import {DOCTORS_DISCOVERY_TOKENS} from './tokens';

// Deferred DI wiring for the doctors-discovery module (CLAUDE.md §5.5/§5.6). The central container
// reconciler calls this once at boot; it binds only what this module owns (its service +
// controller). Kept out of lib/di/container.ts while the repo is mid-parallel-build.
//
// ORDERING (see WIRING MANIFEST): DoctorsDiscoveryService injects DoctorsService (DOCTORS_SERVICE),
// ScheduleService (SCHEDULES_SERVICE), ConsultationsService (CONSULTATIONS_SERVICE),
// SpecialtiesService (SPECIALTIES_TOKENS) and IdentityClient (TOKENS.IdentityClient) — so this MUST
// run AFTER registerDoctors, registerSchedules, registerSpecialties, registerConsultations, and the
// infrastructure registrations. tsyringe resolves lazily, but registering last is safest.
export function registerDoctorsDiscovery(c: DependencyContainer): void {
  c.registerSingleton<DoctorsDiscoveryService>(
    DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryService,
    DoctorsDiscoveryService,
  );
  c.registerSingleton<DoctorsDiscoveryController>(
    DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryController,
    DoctorsDiscoveryController,
  );
}
