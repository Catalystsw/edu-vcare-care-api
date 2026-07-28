import {inject, injectable} from 'tsyringe';
import {PATIENT_TOKENS} from '../tokens';
import {PROFILE_ACCESS_STATUSES, RECORD_ACCESS_STATUSES} from '../enums';
import type {PatientProfile} from '../entity/patient-profile.entity';
import {
  InvalidDateOfBirthError,
  InvalidTimezoneError,
  PatientProfileNotFoundError,
  TimezoneRequiredError,
} from '../errors';
import {
  findByPublicId,
  findByUserId,
  insertProfile,
  updateByUserId,
} from '../repository/patient-profile.repository';
import type {
  ConsultationRelationshipPort,
  PatientCaller,
  PatientProfilePatch,
  PatientUpsertInput,
} from '../types';

// A pg unique-violation (SQLSTATE 23505) — a concurrent lazy-create tripped
// uq_patient_profiles_user_id (spec §4 rule 3). Narrowed without importing pg internals.
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as {code?: string}).code === '23505';
}

// IANA-zone validity via the platform Intl database — a valid zone constructs, an invalid one
// throws RangeError. Pure, no inline ms math (CLAUDE.md §8).
function isValidTimezone(tz: string | undefined | null): tz is string {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: tz});
    return true;
  } catch {
    return false;
  }
}

// A supplied dateOfBirth must be a real calendar date and not in the future (spec §4 rule 8).
function assertDateOfBirthSane(value: string | null | undefined): void {
  if (value === undefined || value === null) return;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() > Date.now()) {
    throw InvalidDateOfBirthError;
  }
}

// The patient-side profile + read-access authority (spec §1, §3, §4). Owns the lazy upsert, the
// one-profile-per-user race resolution, and the self-or-consulted-doctor 404-on-cross-owner
// access rule. It NEVER writes clinical fields (those live on medical_records, US5) and NEVER
// trusts a client-supplied identity — the acting user is always the verified JWT subject.
@injectable()
export class PatientService {
  constructor(
    @inject(PATIENT_TOKENS.ConsultationRelationshipPort)
    private readonly consultationRelationship: ConsultationRelationshipPort,
  ) {}

  // GET /patients/me — the caller's own active profile, or 404 before the first lazy upsert
  // (spec §4 rule 1). Ownership is by user_id from the verified token.
  async getOwnProfile(userId: number): Promise<PatientProfile> {
    const profile = await findByUserId(userId);
    if (!profile) throw PatientProfileNotFoundError;
    return profile;
  }

  // PATCH /patients/me — lazy upsert (spec §4 rules 1–3). If no active profile exists, CREATE
  // one (200, not 201) requiring a valid timezone; otherwise UPDATE in place. A concurrent
  // create that trips the partial-unique index is caught and resolved by re-reading + updating,
  // never surfaced as a 500.
  async upsertOwnProfile(userId: number, input: PatientUpsertInput): Promise<PatientProfile> {
    assertDateOfBirthSane(input.dateOfBirth);

    // A timezone explicitly supplied in the body must be valid on BOTH branches (spec §4 rule 2).
    if (input.timezone !== undefined && !isValidTimezone(input.timezone)) {
      throw InvalidTimezoneError;
    }

    const existing = await findByUserId(userId);
    if (existing) {
      return updateByUserId(userId, this.toPatch(input));
    }

    // Create branch: timezone required — body first, else the non-authoritative JWT tz claim.
    const timezone = input.timezone ?? (isValidTimezone(input.jwtTimezone) ? input.jwtTimezone : undefined);
    if (!timezone) throw TimezoneRequiredError;

    try {
      return await insertProfile({...this.toPatch(input), user_id: userId, timezone});
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Lost the concurrent lazy-create race — the row now exists; apply our update to it.
        const now = await findByUserId(userId);
        if (now) return updateByUserId(userId, this.toPatch(input));
      }
      throw err;
    }
  }

  // GET /patients/{id} — self OR a doctor with a real care relationship (spec §3.3, §4 rule 4).
  async getProfileForReader(publicId: string, caller: PatientCaller): Promise<PatientProfile> {
    return this.resolveAccessibleProfile(publicId, caller, PROFILE_ACCESS_STATUSES);
  }

  // Access authority for GET /patients/{id}/records — self OR the ASSIGNED doctor (completed
  // consultation only — stricter than profile access, spec §3.4). Returns the resolved target
  // profile so the controller can delegate the listing to the RECORDS_PORT scoped to its id.
  // The record LISTING/DTO/audit is the `records` module's (US5); only the check lives here.
  async assertRecordAccess(publicId: string, caller: PatientCaller): Promise<PatientProfile> {
    return this.resolveAccessibleProfile(publicId, caller, RECORD_ACCESS_STATUSES);
  }

  // Shared self-or-consulted-doctor resolution. Any failure returns 404 PatientProfileNotFound,
  // never 403 — a 403 would leak that the profile exists (spec §4 rule 5, rbac-ownership-guard).
  private async resolveAccessibleProfile(
    publicId: string,
    caller: PatientCaller,
    statuses: readonly string[],
  ): Promise<PatientProfile> {
    const target = await findByPublicId(publicId);
    if (!target) throw PatientProfileNotFoundError;

    // Self — ownership resolved server-side from the token, never from client input.
    if (target.userId === caller.userId) return target;

    // Otherwise only a doctor with a REAL relationship may read it. "is a doctor" (role claim)
    // is necessary but not sufficient — the relationship is verified by a query via the port.
    if (caller.role === 'doctor') {
      const related = await this.consultationRelationship.hasRelationship(
        caller.userId,
        target.id,
        [...statuses],
      );
      if (related) return target;
    }

    throw PatientProfileNotFoundError;
  }

  // Whitelist the upsert input down to writable profile columns only — user_id/public_id/id/
  // timestamps are never here, so a client value for them is ignored (spec §4 rules 6, 7).
  private toPatch(input: PatientUpsertInput): PatientProfilePatch {
    const patch: PatientProfilePatch = {};
    if (input.dateOfBirth !== undefined) patch.date_of_birth = input.dateOfBirth;
    if (input.gender !== undefined) patch.gender = input.gender;
    if (input.bloodType !== undefined) patch.blood_type = input.bloodType;
    if (input.allergies !== undefined) patch.allergies = input.allergies;
    if (input.chronicConditions !== undefined) patch.chronic_conditions = input.chronicConditions;
    if (input.timezone !== undefined) patch.timezone = input.timezone;
    return patch;
  }
}
