import type {DependencyContainer} from 'tsyringe';
import {env} from '../../lib/config/env';
import {LocalStoragePresigner} from '../../lib/storage/storage.presigner';
import type {StorageConfig} from '../../lib/storage/types';
import {toSeconds} from '../../pkg/utils/time';
import {PATIENT_TOKENS} from '../patients/tokens';
import {RecordsPortAdapter} from './adapter/records-port.adapter';
import {RecordsController} from './controller/records.controller';
import {RecordsService} from './service/records.service';
import {RECORDS_CONTROLLER, RECORDS_PORT_ADAPTER, RECORDS_SERVICE, STORAGE_PRESIGNER} from './tokens';

// Deferred DI wiring for the records module (CLAUDE.md §5.5/§5.6). The central container reconciler
// calls this once at boot; kept out of lib/di/container.ts while the repo is mid-parallel-build.
//
// PRECONDITIONS (boot order — see the WIRING MANIFEST):
//   • CONSULTATIONS_SERVICE, DOCTORS_SERVICE, TOKENS.AuditService must already be registered —
//     RecordsService injects them. (All are bound before this in container.ts today.)
//   • This binds RECORDS_PORT_ADAPTER and REBINDS patients' RECORDS_PORT to it, replacing the
//     reconciler's "unbound → 501" state so GET /patients/{id}/records begins listing.
//
// The STORAGE_PRESIGNER instance is (re)bound here from env so records never depends on the doctors
// module's boot order (identical config; Symbol.for de-dupes — last registration wins). A real
// deployment should surface storage TTLs/secrets as zod-validated env (see the WIRING MANIFEST).
export function registerRecords(c: DependencyContainer): void {
  const storageConfig: StorageConfig = {
    bucket: env.s3.bucket,
    region: env.s3.region,
    uploadUrlTtlSeconds: toSeconds(10, 'm'), // short-lived presigned PUT (ADR 0006)
    downloadUrlTtlSeconds: toSeconds(5, 'm'), // short-lived presigned GET, minted per request
  };
  c.registerInstance(STORAGE_PRESIGNER, new LocalStoragePresigner(storageConfig));

  c.registerSingleton<RecordsService>(RECORDS_SERVICE, RecordsService);
  c.registerSingleton<RecordsController>(RECORDS_CONTROLLER, RecordsController);

  // Bind the port adapter, then REBIND patients' RECORDS_PORT to it (last registration wins) — the
  // patients controller's `isRegistered(RecordsPort)` check now passes, so it lists instead of 501.
  c.registerSingleton<RecordsPortAdapter>(RECORDS_PORT_ADAPTER, RecordsPortAdapter);
  c.register(PATIENT_TOKENS.RecordsPort, {useToken: RECORDS_PORT_ADAPTER});
}
