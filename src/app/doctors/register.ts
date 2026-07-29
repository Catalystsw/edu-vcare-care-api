import type {DependencyContainer} from 'tsyringe';
import {env} from '../../lib/config/env';
import {LocalStoragePresigner} from '../../lib/storage/storage.presigner';
import type {StorageConfig} from '../../lib/storage/types';
import {toSeconds} from '../../pkg/utils/time';
import {DoctorsController} from './controller/doctors.controller';
import {DoctorsService} from './service/doctors.service';
import {DOCTORS_CONTROLLER, DOCTORS_SERVICE, STORAGE_PRESIGNER} from './tokens';

// Deferred DI wiring for the doctors module (CLAUDE.md §5.5/§5.6). The central container
// reconciler calls this once at boot; it binds the storage presigner instance, the service, and
// the controller. Kept out of lib/di/container.ts while the repo is mid-parallel-build.
//
// Storage config is built from the existing env (S3_BUCKET/S3_REGION). Presigned-URL TTLs use
// pkg/utils/time (never inline ms math); a real deployment should surface them + storage secrets
// as zod-validated env (STORAGE_UPLOAD_URL_TTL_SECONDS, STORAGE_DOWNLOAD_URL_TTL_SECONDS,
// STORAGE_ENDPOINT) — see the WIRING MANIFEST. Secrets are never logged.
export function registerDoctors(c: DependencyContainer): void {
  const storageConfig: StorageConfig = {
    bucket: env.s3.bucket,
    region: env.s3.region,
    uploadUrlTtlSeconds: toSeconds(10, 'm'), // short-lived presigned PUT (ADR 0006)
    downloadUrlTtlSeconds: toSeconds(5, 'm'), // short-lived presigned GET, minted per request
  };

  c.registerInstance(STORAGE_PRESIGNER, new LocalStoragePresigner(storageConfig));
  c.registerSingleton<DoctorsService>(DOCTORS_SERVICE, DoctorsService);
  c.registerSingleton<DoctorsController>(DOCTORS_CONTROLLER, DoctorsController);
}
