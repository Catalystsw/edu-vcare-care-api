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
routes.use('/patients', patientsRoutes);
routes.use('/help-articles', helpRoutes);
routes.use('/consultations', consultationsRoutes);

// NOTE: `/internal` is deliberately NOT mounted here. It lives OUTSIDE the `/api` prefix,
// mounted on the root app in src/app.ts (service-token only, network-isolated; §14).
