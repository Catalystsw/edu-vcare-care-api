import type {DependencyContainer} from 'tsyringe';
import {SchedulesController} from './controller/schedules.controller';
import {ScheduleService} from './service/schedule.service';
import {SCHEDULES_CONTROLLER, SCHEDULES_SERVICE} from './tokens';

// Deferred DI wiring for the schedules module (CLAUDE.md §5.5/§5.6). The central container
// reconciler calls this once at boot; it binds the service and controller. Kept out of
// lib/di/container.ts while the repo is mid-parallel-build.
//
// PRECONDITION: the DOCTORS_SERVICE token (doctors module) must already be registered — the
// ScheduleService injects DoctorsService for server-side ownership resolution. `registerDoctors`
// therefore runs before `registerSchedules` in the boot sequence (see the WIRING MANIFEST).
export function registerSchedules(c: DependencyContainer): void {
  c.registerSingleton<ScheduleService>(SCHEDULES_SERVICE, ScheduleService);
  c.registerSingleton<SchedulesController>(SCHEDULES_CONTROLLER, SchedulesController);
}
