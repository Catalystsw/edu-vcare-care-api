import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {AppError} from '../../../lib/error/AppError';
import type {IdentityClient} from '../../../lib/identity-client/identity-client';
import type {Logger} from '../../../lib/logger/logger';
import {addTime} from '../../../pkg/utils/time';
import type {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';
import {VerificationStatus} from '../../doctors/enums';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {ConsultationsService} from '../../consultations/service/consultation.service';
import {CONSULTATIONS_SERVICE} from '../../consultations/tokens';
import type {ScheduleService} from '../../schedules/service/schedule.service';
import {SCHEDULES_SERVICE} from '../../schedules/tokens';
import type {SpecialtiesService} from '../../specialties/service/specialty.service';
import {SPECIALTIES_TOKENS} from '../../specialties/tokens';
import {DoctorNotFoundError, ConsultationTypeNotFoundError, InvalidSlotWindowError, InvalidSortFieldError} from '../errors';
import * as searchRepo from '../repository/doctor-search.repository';
import {computeSlots, daysBetween, wallClockToUtc} from '../slot-window';
import type {
  BookingInterval,
  DoctorPublicView,
  DoctorSearchFilter,
  DoctorSearchInput,
  DoctorSortColumn,
  Page,
  SlotComputation,
  SlotQueryInput,
} from '../types';

const DEFAULT_LIMIT = 20;
const MAX_WINDOW_DAYS = 14; // spec §3.3 / §4.4 rule 17 — protects the < 300 ms budget
const HORIZON_DAYS = 60; // spec §3.3 / §4.4 rule 16
const NAME_PLACEHOLDER = 'Unavailable'; // Case 2 hydration miss (spec §4.2 rule 5)

// The three allow-listed, index-backed sort columns (spec §4.3 rule 7). Anything else is rejected
// as InvalidSortField — the value is looked up here and never interpolated into SQL as free text.
const ALLOWED_SORT: readonly DoctorSortColumn[] = ['created_at', 'consultation_fee', 'years_experience'];

// Public discovery — search, detail, computed slots (spec §3, §4). Read-only over Care-owned data:
// no transactions (discovery never writes), throws AppError, returns view shapes the controller
// maps to public DTOs. Eligibility is a SQL/predicate gate (never post-filtered in app code); name
// hydration DEGRADES, never fails (Case 2); slots are computed, never stored (ADR 0001).
@injectable()
export class DoctorsDiscoveryService {
  constructor(
    @inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService,
    @inject(SCHEDULES_SERVICE) private readonly schedules: ScheduleService,
    @inject(CONSULTATIONS_SERVICE) private readonly consultations: ConsultationsService,
    @inject(SPECIALTIES_TOKENS.SpecialtiesService) private readonly specialties: SpecialtiesService,
    @inject(TOKENS.IdentityClient) private readonly identity: IdentityClient,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // ── GET /doctors — search ─────────────────────────────────────────────────────────────────

  async search(input: DoctorSearchInput, correlationId?: string): Promise<Page<DoctorPublicView>> {
    const sortBy = this.assertSort(input.sortBy);
    const filter = await this.buildFilter(input);
    if (filter === null) {
      // An unknown specialty slug matches no doctors — an empty, well-formed page (never an error).
      return {data: [], meta: {nextCursor: null, hasMore: false, count: 0}};
    }

    // `availableFrom` (spec §4.3 rule 10) is a best-effort secondary filter that must NEVER push
    // search past its budget. A full/per-doctor availability scan would blow < 400 ms, so it
    // degrades to "not applied" here (documented in the spec open questions) rather than slowing
    // the page. Prices/specialties/slots are unaffected.
    if (input.availableFrom) {
      this.logger.debug('discovery availableFrom accepted but not applied (budget-safe degrade)', {
        availableFrom: input.availableFrom,
        correlationId,
      });
    }

    const page = await searchRepo.searchDoctors(filter, {
      limit: input.limit ?? DEFAULT_LIMIT,
      cursor: input.cursor,
      sortBy,
      sortOrder: input.sortOrder ?? 'desc',
    });

    if (page.data.length === 0) {
      return {data: [], meta: page.meta};
    }

    // No N+1 for Care data: one batched specialties read for the whole page (spec §4.2 rule 6).
    const specialtiesByDoctor = await searchRepo.findSpecialtiesForDoctors(
      page.data.map((d) => d.id),
    );

    // No N+1 across services: one batched hydration for the page's distinct user ids (rule 4).
    const displayNames = await this.hydrateNames(page.data.map((d) => d.userId), correlationId);

    const data: DoctorPublicView[] = page.data.map((doctor) => ({
      doctor,
      specialties: specialtiesByDoctor.get(doctor.id) ?? [],
      displayName: displayNames.get(doctor.userId) ?? NAME_PLACEHOLDER,
    }));

    return {data, meta: page.meta};
  }

  // ── GET /doctors/{id} — public detail ─────────────────────────────────────────────────────

  async getPublicDoctor(publicId: string, correlationId?: string): Promise<DoctorPublicView> {
    const doctor = await this.requireEligible(publicId);
    const specialties = await this.specialties.listByDoctorId(doctor.id);
    const displayNames = await this.hydrateNames([doctor.userId], correlationId);
    return {
      doctor,
      specialties,
      displayName: displayNames.get(doctor.userId) ?? NAME_PLACEHOLDER,
    };
  }

  // ── GET /doctors/{id}/slots — computed availability ───────────────────────────────────────

  async getSlots(publicId: string, query: SlotQueryInput): Promise<SlotComputation> {
    const doctor = await this.requireEligible(publicId);

    // Type must belong to THIS doctor (active) — else 404 (spec §4.4 rule 18). Its duration_minutes
    // is the slice size (never a global constant).
    const type = await this.schedules.getConsultationType(doctor.id, query.typeId);
    if (!type) throw ConsultationTypeNotFoundError;

    const {from, to} = query;
    const dtz = doctor.timezone;

    // Window bounds (spec §4.4 rule 17): to > from and the span ≤ 14 days.
    const span = daysBetween(from, to);
    if (span <= 0 || span > MAX_WINDOW_DAYS) throw InvalidSlotWindowError;

    // Effective bounds: clamp past (lower = max(startOfDay(from,dtz), now)) and horizon
    // (upper = min(startOfDay(to,dtz), now + 60d)) — spec §4.4 rules 15/16.
    const now = new Date();
    const lower = new Date(Math.max(wallClockToUtc(from, 0, dtz).getTime(), now.getTime()));
    const upper = new Date(
      Math.min(wallClockToUtc(to, 0, dtz).getTime(), addTime(HORIZON_DAYS, 'd', now).getTime()),
    );

    const meta = {
      doctorTimezone: dtz,
      // Public route: an anonymous caller has no patient profile, so the rendering label falls back
      // to the doctor tz (spec §3.3). Instants are UTC regardless. Soft-auth patient-tz resolution
      // is deferred (see WIRING MANIFEST / spec OQ #3).
      patientTimezone: dtz,
      typeId: query.typeId,
      durationMinutes: type.durationMinutes,
    };

    // Fully-past or beyond-horizon window ⇒ empty data (not an error) — spec §4.5.
    if (lower.getTime() >= upper.getTime()) {
      return {slots: [], ...meta};
    }

    // LOAD (one indexed query each — no N+1 across the window, spec §4.4 rule 19).
    const workingHours = await this.schedules.getWorkingHours(doctor.id);
    const {data: exceptions} = await this.schedules.getExceptions(
      doctor.id,
      {from, to},
      {limit: 100},
    );
    const booked = await this.consultations.getBookedForDoctor(doctor.id, {from: lower, to: upper});
    const bookings: BookingInterval[] = booked.map((c) => ({start: c.startsAt, end: c.endsAt}));

    const slots = computeSlots({
      from,
      to,
      timezone: dtz,
      durationMinutes: type.durationMinutes,
      lower,
      upper,
      workingHours,
      exceptions,
      bookings,
    });

    return {slots, ...meta};
  }

  // ── internals ─────────────────────────────────────────────────────────────────────────────

  // Eligibility gate shared by detail + slots (spec §4.1 rule 2): resolve by public_id AND the
  // eligibility predicate; an ineligible/missing doctor is a single 404 (never 403 — no existence
  // leak). getByPublicId already excludes soft-deleted rows; we add verified + accepting.
  private async requireEligible(publicId: string): Promise<DoctorProfile> {
    const doctor = await this.doctors.getByPublicId(publicId);
    if (!doctor || !this.isEligible(doctor)) throw DoctorNotFoundError;
    return doctor;
  }

  private isEligible(doctor: DoctorProfile): boolean {
    return (
      doctor.verificationStatus === VerificationStatus.Verified && doctor.isAcceptingPatients
    );
  }

  // Map/validate sortBy against the allow-list (spec §4.3 rule 7). Default created_at; an
  // out-of-list value is a distinct 400 InvalidSortField (never a generic ValidationError).
  private assertSort(sortBy?: string): DoctorSortColumn {
    if (sortBy === undefined) return 'created_at';
    if ((ALLOWED_SORT as readonly string[]).includes(sortBy)) return sortBy as DoctorSortColumn;
    throw InvalidSortFieldError;
  }

  // Build the index-backed search filter. Resolves the specialty slug → numeric id (returns null
  // when the slug is unknown, so the caller short-circuits to an empty page). Enforces
  // maxFee >= minFee (spec §3.1) as a 400 ValidationError.
  private async buildFilter(input: DoctorSearchInput): Promise<DoctorSearchFilter | null> {
    if (input.minFee !== undefined && input.maxFee !== undefined && input.maxFee < input.minFee) {
      throw new AppError('ValidationError', 400, 'maxFee must be >= minFee');
    }

    const filter: DoctorSearchFilter = {};
    if (input.specialty) {
      const specialty = await this.specialties.resolveBySlug(input.specialty);
      if (!specialty) return null; // unknown slug ⇒ no matching doctors
      filter.specialtyId = specialty.id;
    }
    if (input.language !== undefined) filter.language = input.language;
    if (input.minFee !== undefined) filter.minFee = input.minFee;
    if (input.maxFee !== undefined) filter.maxFee = input.maxFee;
    return filter;
  }

  // Case 2 (ADR 0003) — ONE batched hydration for the page's distinct user ids. DEGRADE, NEVER
  // FAIL: hydrateUsers never throws; any id absent from the map renders the placeholder. Names are
  // never logged. Returns userId → displayName for the ids that resolved.
  private async hydrateNames(userIds: number[], correlationId?: string): Promise<Map<number, string>> {
    const names = new Map<number, string>();
    const distinct = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (distinct.length === 0) return names;

    const hydrated = await this.identity.hydrateUsers(distinct, correlationId);
    for (const [id, user] of hydrated) {
      names.set(id, user.fullName);
    }
    return names;
  }
}
