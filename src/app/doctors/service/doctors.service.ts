import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {db} from '../../../lib/knex/knex';
import type {Logger} from '../../../lib/logger/logger';
import {AppError} from '../../../lib/error/AppError';
import type {StoragePresigner} from '../../../lib/storage/storage.presigner';
import {DocumentStatus, DocumentType, VerificationStatus} from '../enums';
import {
  DoctorProfileExistsError,
  DoctorProfileNotFoundError,
  InvalidFileTypeError,
  InvalidStorageKeyError,
  InvalidTimezoneError,
} from '../errors';
import type {DoctorApplyDto} from '../dto/doctor-apply.dto';
import type {DoctorUpdateDto} from '../dto/doctor-update.dto';
import type {UploadUrlRequestDto} from '../dto/upload-url-request.dto';
import type {VerificationDocumentCreateDto} from '../dto/verification-document-create.dto';
import {DoctorProfile} from '../entity/doctor-profile.entity';
import {
  findByDoctorId,
  insertVerificationDocument,
} from '../repository/verification-document.repository';
import {
  findById,
  findByPublicId,
  findByUserId,
  insertDoctorProfile,
  listDoctorProfiles,
  updateDoctorProfile,
  updateVerificationStatus,
} from '../repository/doctor-profile.repository';
import {STORAGE_PRESIGNER} from '../tokens';
import type {
  CreateDoctorProfileInput,
  DoctorApplication,
  DoctorProfileFilter,
  DoctorProfilePageParams,
  DocumentWithUrl,
  Page,
  UpdateDoctorProfileInput,
} from '../types';

// Object-storage key namespace for a doctor's credential files (spec §6, rule 7):
// `verification-documents/{doctorPublicId}/{uuidv4}.{ext}`.
const DOCUMENT_KEY_PREFIX = 'verification-documents';

// MIME allow-list → file extension (spec §3.1 / §4). Any other type → 400 InvalidFileType.
const ALLOWED_FILE_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

// Postgres unique_violation — a concurrent apply losing the uq_doctor_profiles_user_id race.
const PG_UNIQUE_VIOLATION = '23505';

// True iff `tz` is a valid IANA zone (spec §4.8). Intl throws RangeError for an unknown zone.
function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, {timeZone: tz});
    return true;
  } catch {
    return false;
  }
}

// Doctors onboarding + self-service (spec §3, §4). Owns transactions and business rules; throws
// AppError; returns entities/composite shapes (the controller maps to DTOs). Also exposes the
// read + status methods the admin (US2) and discovery (US3) modules depend on.
@injectable()
export class DoctorsService {
  constructor(
    @inject(STORAGE_PRESIGNER) private readonly presigner: StoragePresigner,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // ---- Self-service (controller-facing) ----

  // POST /doctors/apply. Creates the caller's single profile in `pending` / not-accepting
  // (rule 2), all-or-nothing with any specialty linkage (rule 9). One-per-user is advisory here
  // AND enforced by the DB — a unique-violation maps to 409, never a 500 (rule 1).
  async apply(userId: number, dto: DoctorApplyDto): Promise<DoctorProfile> {
    const timezone = this.assertTimezone(dto.timezone);

    // Advisory pre-check (fast, friendly 409 in the common case).
    const existing = await findByUserId(userId);
    if (existing) {
      throw DoctorProfileExistsError;
    }

    const input: CreateDoctorProfileInput = {
      userId,
      headline: dto.headline,
      bio: dto.bio ?? null,
      yearsExperience: dto.yearsExperience,
      languages: dto.languages,
      consultationFee: dto.consultationFee,
      currency: dto.currency.toUpperCase(), // normalize (rule 8); dto treated read-only
      defaultSlotMinutes: dto.defaultSlotMinutes,
      timezone,
      verificationStatus: VerificationStatus.Pending, // rule 2 — self-service never promotes
      isAcceptingPatients: false, // rule 2
    };

    const trx = await db.transaction();
    try {
      const profile = await insertDoctorProfile(input, trx);
      // Specialty linkage (dto.specialtyIds) is part of THIS transaction (rule 9). The
      // doctor_specialties join is owned by the specialties seam; until it lands, linkage is
      // deferred (spec §8 open question #2) — the profile still commits atomically.
      await trx.commit();
      return profile;
    } catch (err) {
      await trx.rollback();
      // The DB is the arbiter of the concurrent-apply race (rule 1): a unique-violation is a
      // 409, not a 500.
      if (this.isUniqueViolation(err)) {
        throw DoctorProfileExistsError;
      }
      throw err;
    }
  }

  // GET /doctors/me — the caller's own profile or 404 (rule 3).
  async getMyProfile(userId: number): Promise<DoctorProfile> {
    return this.requireOwnProfile(userId);
  }

  // PATCH /doctors/me. Owner-only partial update. `verificationStatus`/`userId`/`publicId` are
  // absent from the DTO, so self-service can never mutate them (rule 5); `isAcceptingPatients`
  // is freely togglable regardless of verification_status (rule 4).
  async updateMyProfile(userId: number, dto: DoctorUpdateDto): Promise<DoctorProfile> {
    const profile = await this.requireOwnProfile(userId);

    const patch: UpdateDoctorProfileInput = {};
    if (dto.headline !== undefined) patch.headline = dto.headline;
    if (dto.bio !== undefined) patch.bio = dto.bio;
    if (dto.yearsExperience !== undefined) patch.yearsExperience = dto.yearsExperience;
    if (dto.languages !== undefined) patch.languages = dto.languages;
    if (dto.consultationFee !== undefined) patch.consultationFee = dto.consultationFee;
    if (dto.currency !== undefined) patch.currency = dto.currency.toUpperCase(); // rule 8
    if (dto.defaultSlotMinutes !== undefined) patch.defaultSlotMinutes = dto.defaultSlotMinutes;
    if (dto.timezone !== undefined) patch.timezone = this.assertTimezone(dto.timezone); // rule 8
    if (dto.isAcceptingPatients !== undefined) patch.isAcceptingPatients = dto.isAcceptingPatients;

    if (Object.keys(patch).length === 0) {
      throw new AppError('ValidationError', 400, 'At least one field is required');
    }

    return updateDoctorProfile(profile.id, patch);
  }

  // POST /doctors/me/documents/upload-url. Validates the MIME type, builds a caller-namespaced
  // key (the client never supplies one), and mints a short-lived presigned PUT (spec §6). The
  // key/URL are never logged.
  async createUploadUrl(userId: number, dto: UploadUrlRequestDto) {
    const profile = await this.requireOwnProfile(userId);

    const ext = ALLOWED_FILE_TYPES[dto.fileType];
    if (!ext) {
      throw InvalidFileTypeError;
    }

    const key = this.presigner.buildKey(DOCUMENT_KEY_PREFIX, profile.publicId, ext);
    return this.presigner.presignUpload({key, contentType: dto.fileType});
  }

  // POST /doctors/me/documents. Re-validates the recorded key belongs to the caller's namespace
  // (rule 7 — 400 InvalidStorageKey), then records it `pending` (rule 6). Returns the document
  // with a freshly-minted signed GET (never stored, never logged).
  async recordDocument(
    userId: number,
    dto: VerificationDocumentCreateDto,
  ): Promise<DocumentWithUrl> {
    const profile = await this.requireOwnProfile(userId);

    const namespace = `${DOCUMENT_KEY_PREFIX}/${profile.publicId}/`;
    if (!dto.fileUrl.startsWith(namespace)) {
      throw InvalidStorageKeyError;
    }

    const document = await insertVerificationDocument({
      doctorId: profile.id,
      type: dto.type as DocumentType,
      fileUrl: dto.fileUrl,
      status: DocumentStatus.Pending, // rule 6
    });

    return {document, signedUrl: await this.presigner.presignDownload({key: document.fileUrl})};
  }

  // GET /doctors/me/application — the caller's profile plus every document, each with a fresh
  // signed GET (spec §4.6). No N+1: documents are loaded in one index-backed query.
  async getMyApplication(userId: number): Promise<DoctorApplication> {
    const doctor = await this.requireOwnProfile(userId);
    const documents = await findByDoctorId(doctor.id);
    const withUrls: DocumentWithUrl[] = await Promise.all(
      documents.map(async (document) => ({
        document,
        signedUrl: await this.presigner.presignDownload({key: document.fileUrl}),
      })),
    );
    return {doctor, documents: withUrls};
  }

  // ---- Consumer surface (admin US2 / discovery US3 depend on these) ----

  // Nullable read by numeric Identity user_id (discovery name-hydration / ownership checks).
  async getProfileByUserId(userId: number, conn?: Knex): Promise<DoctorProfile | null> {
    return findByUserId(userId, conn ?? db);
  }

  // Nullable read by external public_id (US2/US3 address doctors by UUID).
  async getByPublicId(publicId: string, conn?: Knex): Promise<DoctorProfile | null> {
    return findByPublicId(publicId, conn ?? db);
  }

  // Admin-driven verification_status transition (US2, Cases 1 & 3). Accepts a public_id (string)
  // or a numeric id; composes into a caller trx via `conn`. 404 if the target is unknown.
  async setVerificationStatus(
    idOrPublicId: string | number,
    status: VerificationStatus,
    conn?: Knex,
  ): Promise<DoctorProfile> {
    const connection = conn ?? db;
    const target =
      typeof idOrPublicId === 'number'
        ? await findById(idOrPublicId, connection)
        : await findByPublicId(idOrPublicId, connection);
    if (!target) {
      throw DoctorProfileNotFoundError;
    }
    return updateVerificationStatus(target.id, status, connection);
  }

  // Cursor-paginated applications list for the US2 admin surface.
  async listApplications(
    filter: DoctorProfileFilter,
    page: DoctorProfilePageParams,
    conn?: Knex,
  ): Promise<Page<DoctorProfile>> {
    return listDoctorProfiles(filter, page, conn ?? db);
  }

  // ---- internals ----

  // Ownership resolver: load the caller's own profile by JWT user_id or 404 (rule 3). There is
  // no :id param on any self-service route, so cross-owner access is structurally impossible.
  private async requireOwnProfile(userId: number): Promise<DoctorProfile> {
    const profile = await findByUserId(userId);
    if (!profile) {
      throw DoctorProfileNotFoundError;
    }
    return profile;
  }

  private assertTimezone(tz: string): string {
    if (!isValidIanaTimezone(tz)) {
      throw InvalidTimezoneError;
    }
    return tz;
  }

  private isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as {code?: string}).code === PG_UNIQUE_VIOLATION;
  }
}
