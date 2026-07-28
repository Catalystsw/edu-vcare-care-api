import type {DependencyContainer} from 'tsyringe';
import {AdminController} from './controller/admin.controller';
import {AdminService} from './service/admin.service';
import {ADMIN_CONTROLLER, ADMIN_SERVICE} from './tokens';

// Deferred DI wiring for the admin module (CLAUDE.md §5.5/§5.6). The central container reconciler
// calls this once at boot — AFTER the infrastructure + doctors registrations, since AdminService
// injects DoctorsService (DOCTORS_SERVICE), AuditService and IdentityClient (both bound in
// lib/di/container.ts). Kept out of container.ts while the repo is mid-parallel-build.
//
// WIRING (see manifest): in src/lib/di/container.ts, after registerDoctors(container), add
//   registerAdmin(container);
// and in src/routes.ts mount `adminRoutes` at '/admin'.
export function registerAdmin(c: DependencyContainer): void {
  c.registerSingleton<AdminService>(ADMIN_SERVICE, AdminService);
  c.registerSingleton<AdminController>(ADMIN_CONTROLLER, AdminController);
}
