import {Router} from 'express';
import {healthRouter} from './app/health/health.routes';
import {auditRouter} from './app/audit/routes';
import {doctorsRoutes} from './app/doctors/routes';
import {patientsRoutes} from './app/patients/routes';
import {helpRoutes} from './app/help/routes';
import {specialtiesRoutes} from './app/specialties/routes';
import {schedulesRoutes} from './app/schedules/routes';
import {adminRoutes} from './app/admin/routes';
import {consultationsRoutes} from './app/consultations/routes';
import {doctorsDiscoveryRoutes} from './app/doctors-discovery/routes';
import {consultationRecordRoutes, recordsRoutes} from './app/records/routes';
import {aiRoutes} from './app/ai/routes';

// Root API router, mounted at /api in app.ts. Module routers are added here
// as bounded contexts land (doctors, specialties, schedules, consultations,
// records, patients, help, audit) — see CLAUDE.md §3.
export const routes = Router();

routes.use('/health', healthRouter);
routes.use('/audit-logs', auditRouter);
routes.use('/specialties', specialtiesRoutes);
routes.use('/admin', adminRoutes);
// `/doctors/me` (schedules self-service) is mounted BEFORE `/doctors` so that
// /doctors/me/working-hours|exceptions|consultation-types resolve to the schedules router.
// The doctors router only exact-matches `/me` (no `/:id`), so Express would fall through
// regardless — but the explicit ordering keeps the intent unambiguous.
routes.use('/doctors/me', schedulesRoutes);
routes.use('/doctors', doctorsRoutes);
// Public discovery mounts LAST in the `/doctors` fall-through chain (after `/doctors/me` schedules
// and `/doctors` onboarding), capturing GET `/`, `/:id/slots`, `/:id`. Its `/:id` must sit after
// onboarding's exact `/apply` + `/me` routes so those are never swallowed by the `:id` param.
routes.use('/doctors', doctorsDiscoveryRoutes);
routes.use('/patients', patientsRoutes);
routes.use('/help-articles', helpRoutes);
routes.use('/consultations', consultationsRoutes);
// records: `/records` sub-tree, plus a `/consultations/:id/record` create router mounted alongside
// the consultations router (no path collision — consultations has no `/:id/record`).
routes.use('/records', recordsRoutes);
routes.use('/consultations', consultationRecordRoutes);
// ai (Phase-2a LLM complaint parsing). Both paths are plain literal segments — `/complaint-parses`
// and `/inferences` — with no route parameters, so there is no collision with anything above and no
// ordering constraint. This mount and lib/di/container.ts are the ONLY two files in the repo that
// reference src/app/ai/** — no Care core path may depend on the module (docs/ai/spec.md §13.3).
routes.use('/ai', aiRoutes);

// NOTE: `/internal` is deliberately NOT mounted here. It lives OUTSIDE the `/api` prefix,
// mounted on the root app in src/app.ts (service-token only, network-isolated; §14).
