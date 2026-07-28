import type {DependencyContainer} from 'tsyringe';
import {InternalController} from './controller/internal.controller';
import {InternalService} from './service/internal.service';
import {INTERNAL_TOKENS} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6). The central reconciler calls this once at
// boot with the shared DI container — keeping lib/di/container.ts untouched while the repo is built
// in parallel. Registers the module's service + controller as singletons.
//
// DI PRECONDITION: InternalService injects `DOCTORS_SERVICE` and `SPECIALTIES_TOKENS.SpecialtiesService`
// (both cross-module reads via services, never repositories — CLAUDE.md §3). `registerDoctors` and
// `registerSpecialties` MUST have run before an InternalController is resolved. Resolution is lazy
// (per request, see routes.ts), so registration ORDER at boot is unconstrained — only the resolve
// site must post-date all three registrations, which holds at request time.
export function registerInternal(container: DependencyContainer): void {
  container.registerSingleton<InternalService>(INTERNAL_TOKENS.InternalService, InternalService);
  container.registerSingleton<InternalController>(
    INTERNAL_TOKENS.InternalController,
    InternalController,
  );
}
