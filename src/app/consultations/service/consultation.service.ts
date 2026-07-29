import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {AppError} from '../../../lib/error/AppError';
import type {IdentityClient} from '../../../lib/identity-client/identity-client';
import {db} from '../../../lib/knex/knex';
import type {Logger} from '../../../lib/logger/logger';
import {redis} from '../../../lib/redis/redis';
import {addTime, isPast} from '../../../pkg/utils/time';
import type {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {PatientService} from '../../patients/service/patient.service';
import {PATIENT_TOKENS} from '../../patients/tokens';
import type {ScheduleService} from '../../schedules/service/schedule.service';
import {SCHEDULES_SERVICE} from '../../schedules/tokens';
import {
  BOOKING_HORIZON_DAYS,
  CALENDAR_MAX_RANGE_DAYS,
  DEFAULT_PAGE_LIMIT,
  NO_SHOW_GRACE_MINUTES,
  POLICY_WINDOW_HOURS,
  SESSION_WINDOW_LEAD_MINUTES,
} from '../config';
import type {Consultation} from '../entity/consultation.entity';
import {ConsultationStatus, isTerminalStatus, ListRole} from '../enums';
import {
  ConsultationNotFoundError,
  ConsultationTypeNotFoundError,
  DoctorNotEligibleError,
  EmailNotVerifiedError,
  ForbiddenError,
  InvalidQueryError,
  InvalidTransitionError,
  NoShowTooEarlyError,
  OutsidePolicyWindowError,
  OutsideSessionWindowError,
  PatientTimezoneRequiredError,
  RuleViolationError,
  SlotUnavailableError,
} from '../errors';
import * as repo from '../repository/consultation.repository';
import {isWithinWorkingHours, toWallClock} from '../schedule-window';
import type {
  CalendarQueryInput,
  ConsultationCaller,
  ConsultationPageParams,
  ConsultationView,
  CreateConsultationInput,
  InstantWindow,
  ListQueryInput,
  Page,
  Participation,
  RescheduleInput,
  UpdateConsultationInput,
} from '../types';
import {VerificationStatus} from '../../doctors/enums';

// Postgres SQLSTATE for an exclusion-constraint violation (excl_consultations_no_overlap).
const PG_EXCLUSION_VIOLATION = '23P01';

// Booking + full lifecycle of a consultation (spec §4). Owns transactions and every scheduling/
// lifecycle business rule; throws AppError; returns ConsultationView (entity + meeting-url
// visibility) — the controller maps to the DTO. Non-overlap is a DB invariant (the service catches
// 23P01, never pre-checks as the arbiter — spec §4.1 rule 1). Ownership/participation is resolved
// server-side from the verified JWT; X-User-Id is never trusted (CLAUDE.md §14).
@injectable()
export class ConsultationsService {
  constructor(
    @inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService,
    @inject(SCHEDULES_SERVICE) private readonly schedules: ScheduleService,
    @inject(PATIENT_TOKENS.PatientService) private readonly patients: PatientService,
    @inject(TOKENS.IdentityClient) private readonly identity: IdentityClient,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // ======================================================================================
  // Booking (POST /consultations)
  // ======================================================================================

  // Book a consultation (spec §4.1). One service-owned transaction: eligibility + time guards,
  // snapshot the terms, INSERT 'booked'. The exclusion constraint is the sole overlap arbiter —
  // a 23P01 becomes 409 SlotUnavailable. strict idempotency (route middleware) absorbs duplicate
  // submits; the constraint stops distinct concurrent bookings (spec §4.1 rules 1, 8, 9).
  async book(caller: ConsultationCaller, input: CreateConsultationInput): Promise<ConsultationView> {
    // rule 3 — verified/active email, read from the verified token (never re-checked over network).
    if (caller.status !== 'active') {
      throw EmailNotVerifiedError;
    }

    // rule 7 — resolve the patient profile + its snapshot timezone (no profile ⇒ no tz ⇒ 422).
    const patient = await this.requirePatientProfileForBooking(caller.userId);

    // rule 2 — doctor eligibility (verified + accepting + non-deleted). getByPublicId already
    // excludes soft-deleted; null/ineligible collapses to a single 403 (no existence leak).
    const doctor = await this.doctors.getByPublicId(input.doctorId);
    if (!doctor || !this.isEligible(doctor)) {
      throw DoctorNotEligibleError;
    }

    // The type is the duration + price snapshot source (rule 6); must be THIS doctor's active type.
    const type = await this.schedules.getConsultationType(doctor.id, input.typeId);
    if (!type) {
      throw ConsultationTypeNotFoundError;
    }

    const startsAt = new Date(input.startsAt);
    const endsAt = addTime(type.durationMinutes, 'm', startsAt);

    // rule 4 — future-only, ≤ horizon (doctor tz). rule 5 — inside working hours (doctor tz).
    this.assertBookingTime(startsAt);
    await this.assertWithinWorkingHours(doctor, startsAt, endsAt);

    const trx = await db.transaction();
    let created: Consultation;
    try {
      created = await repo.insertConsultation(
        {
          doctorId: doctor.id,
          patientId: patient.id,
          typeId: type.id,
          startsAt,
          endsAt,
          durationMinutes: type.durationMinutes, // snapshot (rule 6)
          priceAmount: type.price, // snapshot — minor units
          currency: doctor.currency, // snapshot
          status: ConsultationStatus.Booked, // explicit — no DB default (spec §2)
          complaintText: input.complaintText ?? null,
          patientTimezone: patient.timezone, // snapshot
        },
        trx,
      );
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw this.mapOverlap(err);
    }

    // Public ids for the DTO come from the already-loaded rows (the INSERT RETURNING has no joins).
    created.doctorPublicId = doctor.publicId;
    created.patientPublicId = patient.publicId;
    created.typePublicId = type.publicId;

    await this.invalidateDoctorAvailability(doctor.id);
    return {consultation: created, revealMeetingUrl: false};
  }

  // ======================================================================================
  // Lifecycle PATCHes
  // ======================================================================================

  // join (booked → waiting) — participant only; only inside the session window
  // [starts − lead, ends) (spec §4.2 rule 12). Sets joined_at (first join) and reveals the link.
  async join(caller: ConsultationCaller, publicId: string): Promise<ConsultationView> {
    return this.inLifecycleTrx(caller, publicId, (consultation, participation) => {
      this.assertParticipant(participation);
      this.assertNotTerminal(consultation);
      if (consultation.status !== ConsultationStatus.Booked) {
        throw InvalidTransitionError;
      }
      if (!this.isWithinSessionWindow(consultation)) {
        throw OutsideSessionWindowError;
      }
      const patch = {
        status: ConsultationStatus.Waiting,
        ...(consultation.joinedAt ? {} : {joinedAt: new Date()}),
      };
      return {patch, revealMeetingUrl: true};
    });
  }

  // start (waiting → in_progress) — assigned doctor only (spec §4.2 rule 13).
  async start(caller: ConsultationCaller, publicId: string): Promise<ConsultationView> {
    return this.inLifecycleTrx(caller, publicId, (consultation, participation) => {
      this.assertAssignedDoctor(participation);
      this.assertNotTerminal(consultation);
      if (consultation.status !== ConsultationStatus.Waiting) {
        throw InvalidTransitionError;
      }
      return {patch: {status: ConsultationStatus.InProgress}, revealMeetingUrl: true};
    });
  }

  // complete (in_progress → completed) — assigned doctor only; unlocks record creation (US5).
  async complete(caller: ConsultationCaller, publicId: string): Promise<ConsultationView> {
    return this.inLifecycleTrx(caller, publicId, (consultation, participation) => {
      this.assertAssignedDoctor(participation);
      this.assertNotTerminal(consultation);
      if (consultation.status !== ConsultationStatus.InProgress) {
        throw InvalidTransitionError;
      }
      return {patch: {status: ConsultationStatus.Completed}, revealMeetingUrl: false};
    });
  }

  // no-show (active → no_show) — assigned doctor or admin; only after starts + grace (spec §4.2
  // rule 15). `note` (optional) is recorded as the cancel_reason column for the audit trail.
  async noShow(
    caller: ConsultationCaller,
    publicId: string,
    note?: string,
  ): Promise<ConsultationView> {
    return this.inLifecycleTrx(caller, publicId, (consultation, participation) => {
      this.assertDoctorOrAdmin(participation);
      // Only a not-yet-started consultation can be marked no_show (spec §4.2 rule 15). Once the
      // doctor has `start`ed (in_progress) the patient demonstrably showed, so no_show is an invalid
      // transition — restrict the source states to booked|waiting (anything else → InvalidTransition).
      if (
        consultation.status !== ConsultationStatus.Booked &&
        consultation.status !== ConsultationStatus.Waiting
      ) {
        throw InvalidTransitionError;
      }
      if (isPast(addTime(NO_SHOW_GRACE_MINUTES, 'm', consultation.startsAt)) === false) {
        throw NoShowTooEarlyError;
      }
      return {
        patch: {status: ConsultationStatus.NoShow, ...(note ? {cancelReason: note} : {})},
        revealMeetingUrl: false,
      };
    });
  }

  // meeting-link — assigned doctor only; allowed while active (spec §4.2 rule 16). Care stores the
  // opaque URL; it never validates/resolves it (ADR 0009).
  async setMeetingLink(
    caller: ConsultationCaller,
    publicId: string,
    meetingUrl: string,
  ): Promise<ConsultationView> {
    return this.inLifecycleTrx(caller, publicId, (consultation, participation) => {
      this.assertAssignedDoctor(participation);
      this.assertActive(consultation);
      return {patch: {meetingUrl}, revealMeetingUrl: this.isWithinSessionWindow(consultation)};
    });
  }

  // cancel (any active → cancelled) — participant or admin; patient only outside the policy window
  // (spec §4.3 rule 19). Records cancel_reason + cancelled_by; frees the window (spec §4.2 rule 18).
  async cancel(
    caller: ConsultationCaller,
    publicId: string,
    reason: string,
  ): Promise<ConsultationView> {
    return this.inLifecycleTrx(
      caller,
      publicId,
      (consultation, participation) => {
        this.assertParticipantOrAdmin(participation);
        this.assertActive(consultation);
        this.assertPolicyWindow(consultation, participation);
        return {
          patch: {
            status: ConsultationStatus.Cancelled,
            cancelReason: reason,
            cancelledBy: caller.userId,
          },
          revealMeetingUrl: false,
        };
      },
      true, // invalidate the freed window
    );
  }

  // reschedule (booked/waiting → same state, new time) — participant or admin; patient only outside
  // the policy window (spec §4.2 rule 17). Re-runs ALL booking guards for the new start, recomputes
  // ends_at from the EXISTING duration snapshot, re-checks overlap via the constraint (23P01 → 409).
  async reschedule(
    caller: ConsultationCaller,
    publicId: string,
    input: RescheduleInput,
  ): Promise<ConsultationView> {
    const trx = await db.transaction();
    try {
      const consultation = await repo.lockByPublicId(publicId, trx);
      if (!consultation) throw ConsultationNotFoundError;

      const participation = await this.resolveParticipation(caller, consultation);
      this.assertParticipantOrAdmin(participation);

      // Only booked/waiting are reschedulable (spec §4.2 rule 17).
      if (
        consultation.status !== ConsultationStatus.Booked &&
        consultation.status !== ConsultationStatus.Waiting
      ) {
        throw InvalidTransitionError;
      }
      this.assertPolicyWindow(consultation, participation);

      const doctor = await this.doctors.getByPublicId(consultation.doctorPublicId);
      if (!doctor) throw DoctorNotEligibleError;

      const startsAt = new Date(input.startsAt);
      const endsAt = addTime(consultation.durationMinutes, 'm', startsAt); // existing snapshot
      this.assertBookingTime(startsAt);
      await this.assertWithinWorkingHours(doctor, startsAt, endsAt);

      const updated = await repo.updateConsultation(consultation.id, {startsAt, endsAt}, trx);
      await trx.commit();
      await this.invalidateDoctorAvailability(consultation.doctorId);
      return {consultation: updated, revealMeetingUrl: this.isWithinSessionWindow(updated)};
    } catch (err) {
      await trx.rollback();
      throw this.mapOverlap(err);
    }
  }

  // ======================================================================================
  // Reads
  // ======================================================================================

  // GET /consultations/{id} — participant-only detail; a non-participant (non-admin) gets 404, not
  // 403 (spec §4.4 rule 21). meeting_url is gated to the session window (rule 8).
  async getForCaller(caller: ConsultationCaller, publicId: string): Promise<ConsultationView> {
    const consultation = await repo.findByPublicId(publicId);
    if (!consultation) throw ConsultationNotFoundError;
    const participation = await this.resolveParticipation(caller, consultation);
    this.assertParticipantOrAdmin(participation);
    return {consultation, revealMeetingUrl: this.isWithinSessionWindow(consultation)};
  }

  // GET /consultations — the caller's own rows as patient (default) or assigned doctor (spec §3.2,
  // §4.4 rule 22). Cursor-paginated + index-backed. A caller with no matching profile lists empty.
  async listMine(caller: ConsultationCaller, query: ListQueryInput): Promise<Page<Consultation>> {
    const role = query.role ?? ListRole.Patient;
    const profileId =
      role === ListRole.Doctor
        ? (await this.doctors.getProfileByUserId(caller.userId))?.id
        : (await this.findActingPatientId(caller.userId));

    if (!profileId) {
      return {data: [], meta: {nextCursor: null, hasMore: false, count: 0}};
    }

    const page = await repo.listForParticipant(
      {
        column: role === ListRole.Doctor ? 'doctor_id' : 'patient_id',
        profileId,
        status: query.status,
      },
      this.pageParams(query, 'created_at', 'desc'),
    );
    await this.hydrateCounterparties(caller, page.data);
    return page;
  }

  // GET /consultations/waiting-room — the caller-doctor's status='waiting' rows, starts_at asc
  // (spec §3.2). A caller with no doctor profile → 403 (spec §3.4).
  async listWaitingRoom(
    caller: ConsultationCaller,
    query: ListQueryInput,
  ): Promise<Page<Consultation>> {
    const doctorId = await this.requireDoctorId(caller.userId);
    const page = await repo.listWaitingRoom(doctorId, this.pageParams(query, 'starts_at', 'asc'));
    await this.hydrateCounterparties(caller, page.data);
    return page;
  }

  // GET /consultations/calendar — the caller-doctor's rows with starts_at ∈ [from, to), starts_at
  // asc (spec §3.2). Rejects to <= from or an over-wide span (400). No doctor profile → 403.
  async listCalendar(
    caller: ConsultationCaller,
    query: CalendarQueryInput,
  ): Promise<Page<Consultation>> {
    const doctorId = await this.requireDoctorId(caller.userId);
    const window = this.assertCalendarRange(query.from, query.to);
    const page = await repo.listCalendar(doctorId, window, this.pageParams(query, 'starts_at', 'asc'));
    await this.hydrateCounterparties(caller, page.data);
    return page;
  }

  // ======================================================================================
  // Cross-module seams (later modules depend on these)
  // ======================================================================================

  // Discovery/slot subtraction (US3): a doctor's ACTIVE bookings overlapping [from, to). `doctorId`
  // is the doctor_profiles.id the caller has already resolved. Read-only; composes into `conn`.
  async getBookedForDoctor(
    doctorId: number,
    window: InstantWindow,
    conn?: Knex,
  ): Promise<Consultation[]> {
    return repo.findActiveForDoctor(doctorId, window, conn ?? db);
  }

  // The doctor's FUTURE active consultations (starts_at >= now, active states) — the admin
  // suspension follow-up seam (spec §13.7). Admin reads this after suspending a doctor to FLAG
  // (never auto-cancel) the appointments needing manual review. Read-only; composes into `conn`.
  async getFutureActiveForDoctor(doctorId: number, conn?: Knex): Promise<Consultation[]> {
    return repo.findFutureActiveForDoctor(doctorId, new Date(), conn ?? db);
  }

  // Address-by-public-id read (nullable) — used by discovery and any consumer holding a UUID.
  async getById(publicId: string, conn?: Knex): Promise<Consultation | null> {
    return repo.findByPublicId(publicId, conn ?? db);
  }

  // Record-access gate source (records US5): the consultation behind a record surface, addressed by
  // public id (nullable). US5 checks status='completed' + participants against this.
  async getForRecordAccess(publicId: string, conn?: Knex): Promise<Consultation | null> {
    return repo.findByPublicId(publicId, conn ?? db);
  }

  // ======================================================================================
  // internals — guards
  // ======================================================================================

  // Run a lifecycle mutation in one service-owned transaction: lock the row, resolve participation,
  // apply the caller's decision (a patch + reveal flag), read back the joined row. `invalidate`
  // bumps the doctor availability cache after commit (cancel/reschedule free a window).
  private async inLifecycleTrx(
    caller: ConsultationCaller,
    publicId: string,
    decide: (
      consultation: Consultation,
      participation: Participation,
    ) => {patch: UpdateConsultationInput; revealMeetingUrl: boolean},
    invalidate = false,
  ): Promise<ConsultationView> {
    const trx = await db.transaction();
    try {
      const consultation = await repo.lockByPublicId(publicId, trx);
      if (!consultation) throw ConsultationNotFoundError;

      const participation = await this.resolveParticipation(caller, consultation);
      const {patch, revealMeetingUrl} = decide(consultation, participation);

      const updated = await repo.updateConsultation(consultation.id, patch, trx);
      await trx.commit();
      if (invalidate) await this.invalidateDoctorAvailability(consultation.doctorId);
      return {consultation: updated, revealMeetingUrl};
    } catch (err) {
      await trx.rollback();
      throw this.mapOverlap(err);
    }
  }

  private isEligible(doctor: DoctorProfile): boolean {
    return (
      doctor.verificationStatus === VerificationStatus.Verified && doctor.isAcceptingPatients
    );
  }

  // Future-only + ≤ horizon (spec §4.1 rule 4). Past/now or beyond now+horizon → 422 RuleViolation.
  private assertBookingTime(startsAt: Date): void {
    if (isPast(startsAt) || startsAt.getTime() <= Date.now()) {
      throw RuleViolationError;
    }
    if (startsAt.getTime() > addTime(BOOKING_HORIZON_DAYS, 'd').getTime()) {
      throw RuleViolationError;
    }
  }

  // Inside the doctor's effective working hours for that date, evaluated in the doctor tz (spec
  // §4.1 rule 5). Availability inputs (working_hours + exceptions) come from the schedules seam.
  private async assertWithinWorkingHours(
    doctor: DoctorProfile,
    startsAt: Date,
    endsAt: Date,
  ): Promise<void> {
    const workingHours = await this.schedules.getWorkingHours(doctor.id);
    const localDate = toWallClock(startsAt, doctor.timezone).date;
    const nextDay = this.addDays(localDate, 1);
    const {data: exceptions} = await this.schedules.getExceptions(
      doctor.id,
      {from: localDate, to: nextDay},
      {limit: 100},
    );
    if (!isWithinWorkingHours(startsAt, endsAt, doctor.timezone, workingHours, exceptions)) {
      throw RuleViolationError;
    }
  }

  // The session window = [starts − lead, ends) (spec §4.2 rule 12). Used to gate join and to reveal
  // the meeting_url on reads.
  private isWithinSessionWindow(consultation: Consultation): boolean {
    const open = addTime(-SESSION_WINDOW_LEAD_MINUTES, 'm', consultation.startsAt);
    const now = Date.now();
    return now >= open.getTime() && now < consultation.endsAt.getTime();
  }

  // Patients may cancel/reschedule ONLY outside the policy window (spec §4.3 rule 19). Admins and
  // the assigned doctor are unrestricted (rule 20). Inside the window for a patient → 422.
  private assertPolicyWindow(consultation: Consultation, participation: Participation): void {
    if (participation.isAdmin || participation.isDoctor) return;
    const windowOpens = addTime(-POLICY_WINDOW_HOURS, 'h', consultation.startsAt);
    if (Date.now() >= windowOpens.getTime()) {
      throw OutsidePolicyWindowError;
    }
  }

  private assertNotTerminal(consultation: Consultation): void {
    if (isTerminalStatus(consultation.status)) {
      throw InvalidTransitionError; // terminal immutability (spec §4.2 rule 11)
    }
  }

  private assertActive(consultation: Consultation): void {
    // active = booked/waiting/in_progress; anything else (incl. terminal) is not mutable here.
    if (isTerminalStatus(consultation.status)) {
      throw InvalidTransitionError;
    }
  }

  // 404, never 403, for a non-participant (cross-owner cannot distinguish "missing" from "not
  // yours" — spec §3.4). Admin is NOT a participant here (join/detail are participant-only).
  private assertParticipant(participation: Participation): void {
    if (!participation.isPatient && !participation.isDoctor) {
      throw ConsultationNotFoundError;
    }
  }

  private assertParticipantOrAdmin(participation: Participation): void {
    if (!participation.isPatient && !participation.isDoctor && !participation.isAdmin) {
      throw ConsultationNotFoundError;
    }
  }

  // Assigned-doctor-only (start/complete/meeting-link). A participant patient gets 403; a
  // non-participant gets 404 (spec §3.4 — 403 only when the caller IS a participant).
  private assertAssignedDoctor(participation: Participation): void {
    if (participation.isDoctor) return;
    if (participation.isPatient) throw ForbiddenError;
    throw ConsultationNotFoundError;
  }

  // Doctor-or-admin (no-show). A participant patient → 403; a non-participant non-admin → 404.
  private assertDoctorOrAdmin(participation: Participation): void {
    if (participation.isDoctor || participation.isAdmin) return;
    if (participation.isPatient) throw ForbiddenError;
    throw ConsultationNotFoundError;
  }

  // ======================================================================================
  // internals — resolution / helpers
  // ======================================================================================

  // Resolve how the caller relates to a specific consultation, entirely server-side. The row holds
  // profile ids; we resolve the caller's own doctor/patient profile ids and compare.
  private async resolveParticipation(
    caller: ConsultationCaller,
    consultation: Consultation,
  ): Promise<Participation> {
    const [doctorProfile, actingPatientId] = await Promise.all([
      this.doctors.getProfileByUserId(caller.userId),
      this.findActingPatientId(caller.userId),
    ]);
    return {
      isPatient: actingPatientId !== null && actingPatientId === consultation.patientId,
      isDoctor: doctorProfile != null && doctorProfile.id === consultation.doctorId,
      isAdmin: caller.role === 'admin',
    };
  }

  // The acting user's patient_profiles.id, or null if they have none (used for participation +
  // list scoping). Wraps PatientService.getOwnProfile, treating its 404 as "no profile".
  private async findActingPatientId(userId: number): Promise<number | null> {
    try {
      return (await this.patients.getOwnProfile(userId)).id;
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 404) return null;
      throw err;
    }
  }

  // Booking needs the profile AND its timezone snapshot. No profile ⇒ no tz to snapshot ⇒ 422
  // PatientTimezoneRequired (spec §4.1 rule 7). Read-only; the patient sets up their profile first.
  private async requirePatientProfileForBooking(userId: number) {
    try {
      return await this.patients.getOwnProfile(userId);
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 404) {
        throw PatientTimezoneRequiredError;
      }
      throw err;
    }
  }

  // Doctor-only endpoints (waiting-room/calendar): resolve the caller's doctor_profiles.id or 403.
  private async requireDoctorId(userId: number): Promise<number> {
    const profile = await this.doctors.getProfileByUserId(userId);
    if (!profile) throw ForbiddenError;
    return profile.id;
  }

  private pageParams(
    query: {limit?: number; cursor?: string; sortBy?: 'created_at' | 'starts_at'; sortOrder?: 'asc' | 'desc'},
    defaultSortBy: 'created_at' | 'starts_at',
    defaultSortOrder: 'asc' | 'desc',
  ): ConsultationPageParams {
    return {
      limit: query.limit ?? DEFAULT_PAGE_LIMIT,
      cursor: query.cursor,
      sortBy: query.sortBy ?? defaultSortBy,
      sortOrder: query.sortOrder ?? defaultSortOrder,
    };
  }

  // Reject to <= from or an over-wide span (spec §3.2). Interprets the date bounds as UTC-day edges
  // ([from 00:00Z, to 00:00Z)).
  private assertCalendarRange(from: string, to: string): InstantWindow {
    const fromInstant = new Date(`${from}T00:00:00.000Z`);
    const toInstant = new Date(`${to}T00:00:00.000Z`);
    if (
      Number.isNaN(fromInstant.getTime()) ||
      Number.isNaN(toInstant.getTime()) ||
      toInstant.getTime() <= fromInstant.getTime()
    ) {
      throw InvalidQueryError;
    }
    if (toInstant.getTime() - fromInstant.getTime() > addTime(CALENDAR_MAX_RANGE_DAYS, 'd', new Date(0)).getTime()) {
      throw InvalidQueryError;
    }
    return {from: fromInstant, to: toInstant};
  }

  // Add whole days to a YYYY-MM-DD calendar-date string (UTC arithmetic — no DST concern for a
  // pure date bound).
  private addDays(date: string, days: number): string {
    return addTime(days, 'd', new Date(`${date}T00:00:00.000Z`)).toISOString().slice(0, 10);
  }

  // Best-effort Identity Case-2 hydration of counterparty names (spec §4.4 rule 23) — DEGRADE,
  // NEVER FAIL (hydrateUsers never throws). Warms the cache; the contract exposes no name field
  // yet (spec OQ #1), so nothing is surfaced. A read never breaks because Identity is down.
  private async hydrateCounterparties(
    caller: ConsultationCaller,
    consultations: Consultation[],
  ): Promise<void> {
    const ids = new Set<number>();
    for (const c of consultations) {
      if (c.doctorUserId > 0 && c.doctorUserId !== caller.userId) ids.add(c.doctorUserId);
      if (c.patientUserId > 0 && c.patientUserId !== caller.userId) ids.add(c.patientUserId);
    }
    if (ids.size === 0) return;
    await this.identity.hydrateUsers([...ids]);
  }

  // Bump the doctor's availability-cache version so any cached slot window is treated stale after a
  // booking/cancel/reschedule (spec §1). Redis failure is tolerated (CLAUDE.md §11) — never fails
  // the write.
  private async invalidateDoctorAvailability(doctorId: number): Promise<void> {
    try {
      await redis.incr(`availability:doctor:${doctorId}:ver`);
    } catch (err) {
      this.logger.warn('availability-cache invalidation failed (non-fatal)', {
        doctorId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Map a pg exclusion-constraint violation (23P01 from excl_consultations_no_overlap) to 409
  // SlotUnavailable; any other error propagates unchanged (spec §4.1 rule 1).
  private mapOverlap(err: unknown): unknown {
    if (typeof err === 'object' && err !== null && (err as {code?: string}).code === PG_EXCLUSION_VIOLATION) {
      return SlotUnavailableError;
    }
    return err;
  }
}
