import type {DependencyContainer} from 'tsyringe';
import {SpecialtiesController} from './controller/specialty.controller';
import {SpecialtiesService} from './service/specialty.service';
import {SPECIALTIES_TOKENS} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6). The parent wiring calls this once at boot
// with the shared DI container — keeping lib/di/container.ts untouched while the repo is built
// in parallel. Registers the module's service + controller as singletons.
//
// No inter-module DI precondition: SpecialtiesService injects nothing from other modules (the
// doctors module depends on THIS service via setDoctorSpecialties/listByDoctorId, not the
// reverse), so registerSpecialties may run in any order relative to registerDoctors.
export function registerSpecialties(container: DependencyContainer): void {
  container.registerSingleton<SpecialtiesService>(
    SPECIALTIES_TOKENS.SpecialtiesService,
    SpecialtiesService,
  );
  container.registerSingleton<SpecialtiesController>(
    SPECIALTIES_TOKENS.SpecialtiesController,
    SpecialtiesController,
  );
}
