import {Router} from 'express';
import {healthRouter} from './app/health/health.routes';
import {auditRouter} from './app/audit/routes';
import {doctorsRoutes} from './app/doctors/routes';
import {patientsRoutes} from './app/patients/routes';
import {helpRoutes} from './app/help/routes';

// Root API router, mounted at /api in app.ts. Module routers are added here
// as bounded contexts land (doctors, specialties, schedules, consultations,
// records, patients, help, audit) — see CLAUDE.md §3.
export const routes = Router();

routes.use('/health', healthRouter);
routes.use('/audit-logs', auditRouter);
routes.use('/doctors', doctorsRoutes);
routes.use('/patients', patientsRoutes);
routes.use('/help-articles', helpRoutes);

// routes.use('/consultations', consultationRouter);
// routes.use('/internal', internalRouter);   // service-token only (§14)
