import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {restrictTo} from '../../lib/auth/restrict-to';
import {container} from '../../lib/di/container';
import {TOKENS} from '../../lib/di/tokens';
import {AuditController} from './controller/audit.controller';

// Audit routes (spec §3). Mounted at /audit-logs in src/routes.ts. Admin-only, deny-by-default:
// authenticate (verify user JWT) → restrictTo('admin') → controller. No state-changing route —
// entries are written only via the in-process AuditService seam.
export const auditRouter = Router();

const controller = container.resolve<AuditController>(TOKENS.AuditController);

auditRouter.get('/', authenticate, restrictTo('admin'), controller.list);
