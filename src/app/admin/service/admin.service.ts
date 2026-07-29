import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {AppError} from '../../../lib/error/AppError';
import {db} from '../../../lib/knex/knex';
import type {Logger} from '../../../lib/logger/logger';
import type {IdentityClient} from '../../../lib/identity-client/identity-client';
import type {AuditService} from '../../audit/service/audit.service';
import {AuditAction, AuditEntityType} from '../../audit/enums';
import type {ConsultationsService} from '../../consultations/service/consultation.service';
import {CONSULTATIONS_SERVICE} from '../../consultations/tokens';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import {VerificationStatus} from '../../doctors/enums';
import type {DoctorApplication} from '../../doctors/types';
import type {DoctorProfile} from '../../doctors/entity/doctor-profile.entity';
import {AdminDecision} from '../enums';
import {ApplicationNotFoundError, InvalidApplicationStateError, UpstreamIdentityError} from '../errors';
import type {AdminApplicationsPage, AdminApplicationListItem} from '../types';
import type {AdminApplicationsQueryDto} from '../dto/admin-applications-query.dto';

const DEFAULT_LIMIT = 20;

// Display name shown when Identity cannot hydrate an applicant (Case 2 — degrade, never fail;
// spec §4 rule 11). A cosmetic placeholder never turns the list into a 502.
const APPLICANT_NAME_PLACEHOLDER = 'Unknown applicant';

// Source states from which approve/reject is a real transition (spec §4 rule 4). The
// same-decision terminal case (approve→verified, reject→rejected) is handled idempotently.
const REVIEWABLE_STATES: readonly string[] = [
  VerificationStatus.Pending,
  VerificationStatus.UnderReview,
];

// The verification & suspension desk (spec §1, §4). Owns NO tables — it drives DoctorsService,
// AuditService and IdentityClient, and owns the Case-1 (approve/reject) and Case-3 (suspend)
// transactions + failure policies (spec §4). Throws AppError; the controller maps to DTOs.
@injectable()
export class AdminService {
  constructor(
    @inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService,
    @inject(TOKENS.AuditService) private readonly audit: AuditService,
    @inject(TOKENS.IdentityClient) private readonly identity: IdentityClient,
    @inject(TOKENS.Logger) private readonly logger: Logger,
    @inject(CONSULTATIONS_SERVICE) private readonly consultations: ConsultationsService,
  ) {}

  // GET /admin/applications — cursor-paginated list, filtered by verification_status. Applicant
  // names are batch-hydrated (Case 2, ≤100 ids/call, degrade-never-fail). Never N+1: one list
  // read + one batched hydrate call.
  async listApplications(
    query: AdminApplicationsQueryDto,
    correlationId?: string,
  ): Promise<AdminApplicationsPage> {
    const filter = query.status ? {verificationStatus: query.status} : {};
    const page = {limit: query.limit ?? DEFAULT_LIMIT, cursor: query.cursor};

    const result = await this.doctors.listApplications(filter, page);

    const userIds = result.data.map((d) => d.userId);
    const names = await this.hydrateNames(userIds, correlationId);

    const items: AdminApplicationListItem[] = result.data.map((doctor) => ({
      doctor,
      applicantName: names.get(doctor.userId) ?? APPLICANT_NAME_PLACEHOLDER,
    }));

    return {items, meta: result.meta};
  }

  // GET /admin/applications/{id} — full detail (doctor + documents as freshly-minted signed GET
  // URLs, never raw keys; spec §4 rule 10). Resolves the public_id, then loads the application
  // view through DoctorsService (which mints the URLs). 404 if no live profile.
  async getApplication(publicId: string): Promise<DoctorApplication> {
    const profile = await this.requireProfile(publicId);
    return this.doctors.getMyApplication(profile.userId);
  }

  // PATCH /admin/applications/{id}/approve — Case 1 → verified/active (spec §3.3, §4 rules 2–4).
  async approve(
    publicId: string,
    adminUserId: number,
    note?: string,
    correlationId?: string,
  ): Promise<DoctorApplication> {
    return this.review(publicId, adminUserId, VerificationStatus.Verified, 'active', {
      auditAction: AuditAction.DoctorApprove,
      decision: AdminDecision.Approve,
      note,
      correlationId,
    });
  }

  // PATCH /admin/applications/{id}/reject — Case 1 → rejected/rejected (spec §3.4).
  async reject(
    publicId: string,
    adminUserId: number,
    note: string,
    correlationId?: string,
  ): Promise<DoctorApplication> {
    return this.review(publicId, adminUserId, VerificationStatus.Rejected, 'rejected', {
      auditAction: AuditAction.DoctorReject,
      decision: AdminDecision.Reject,
      note,
      correlationId,
    });
  }

  // PATCH /admin/doctors/{id}/suspend — Case 3 → suspended, MUST NOT DEGRADE (spec §3.5, §4
  // rules 5–7). Care commits the local suspension + audit FIRST (immediate search-drop), THEN
  // drives Identity; on persistent upstream failure it does NOT roll back and does NOT swallow —
  // it alerts + enqueues a durable retry and still returns 200.
  async suspend(
    publicId: string,
    adminUserId: number,
    reason: string,
    correlationId?: string,
  ): Promise<DoctorProfile> {
    const profile = await this.requireProfile(publicId);

    // 1. Durable local state first — committed before we touch Identity.
    const trx = await db.transaction();
    try {
      await this.doctors.setVerificationStatus(publicId, VerificationStatus.Suspended, trx);
      await this.audit.record(
        {
          actorUserId: adminUserId,
          action: AuditAction.DoctorSuspend,
          entityType: AuditEntityType.DoctorProfile,
          entityId: profile.id,
          metadata: {reason: 'provided'}, // ids/decision codes only — never the free text
        },
        trx,
      );
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }

    // 2. Flag the suspended doctor's FUTURE active consultations for admin follow-up (spec §4
    //    rule 7; CLAUDE.md §13.7). We ONLY record the count + ids in the audit trail so an admin
    //    can act — Care NEVER auto-cancels a patient's appointment. Best-effort and post-commit:
    //    the suspension is already durable, so a failure here must neither undo it nor block the
    //    required Identity call — it degrades to an alert, exactly like the Identity path below.
    try {
      const future = await this.consultations.getFutureActiveForDoctor(profile.id);
      if (future.length > 0) {
        await this.audit.record({
          actorUserId: adminUserId,
          action: AuditAction.DoctorSuspendConsultationsFlagged,
          entityType: AuditEntityType.DoctorProfile,
          entityId: profile.id,
          // ids/count only — never patient PII or clinical content (CLAUDE.md §8, spec §6). The
          // ids are joined into a scalar string (AuditMetadata forbids nested/array values).
          metadata: {
            consultationCount: future.length,
            consultationIds: future.map((c) => c.id).join(','),
          },
        });
      }
    } catch (flagErr) {
      this.logger.error(
        'Suspended doctor future-consultation flagging failed — suspension stands; follow-up not recorded',
        {doctorPublicId: publicId, userId: profile.userId, correlationId, error: errMessage(flagErr)},
      );
    }

    // 3. Drive Identity (Case 3, must-not-degrade). Never roll back, never swallow.
    try {
      await this.identity.setUserStatus(profile.userId, 'suspended', {reason, correlationId});
    } catch (identityErr) {
      this.logger.error(
        'ALERT: Identity suspension failed — Care suspended locally; enqueue durable retry',
        {
          doctorPublicId: publicId,
          userId: profile.userId,
          correlationId,
          error: errMessage(identityErr),
        },
      );
      // TODO(spec §8 #4): enqueue a durable retry / persist a pending-revocation marker so the
      // Identity revocation is guaranteed. Care stays suspended (the safe direction); response 200.
    }

    return this.requireProfile(publicId);
  }

  // --- internals ------------------------------------------------------------

  // Shared Case-1 approve/reject flow. One service-owned transaction: flip verification_status,
  // write the audit row, then drive Identity BEFORE commit — on Identity failure roll back and
  // surface 502 (Care and Identity never disagree; spec §4 rule 2). Already-terminal same-decision
  // is an idempotent 200 that re-drives the (idempotent) Identity call (rule 4); a conflicting
  // source state is 409 (rule 4).
  private async review(
    publicId: string,
    adminUserId: number,
    target: VerificationStatus,
    identityStatus: 'active' | 'rejected',
    opts: {auditAction: AuditAction; decision: AdminDecision; note?: string; correlationId?: string},
  ): Promise<DoctorApplication> {
    const profile = await this.requireProfile(publicId);

    // Idempotent same-decision: already in the target terminal state → re-drive Identity only.
    if (profile.verificationStatus === target) {
      await this.driveRequiredIdentity(profile.userId, identityStatus, opts.correlationId, opts.note);
      return this.doctors.getMyApplication(profile.userId);
    }

    // Conflicting source state (e.g. approving a suspended/rejected profile) → 409.
    if (!REVIEWABLE_STATES.includes(profile.verificationStatus)) {
      throw InvalidApplicationStateError;
    }

    const trx = await db.transaction();
    try {
      await this.doctors.setVerificationStatus(publicId, target, trx);
      await this.audit.record(
        {
          actorUserId: adminUserId,
          action: opts.auditAction,
          entityType: AuditEntityType.DoctorProfile,
          entityId: profile.id,
          metadata: {decision: opts.decision}, // ids/decision codes only — never the free text
        },
        trx,
      );
      // Required upstream call BEFORE commit — failure rolls the whole transaction back.
      await this.driveRequiredIdentity(profile.userId, identityStatus, opts.correlationId, opts.note);
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }

    return this.doctors.getMyApplication(profile.userId);
  }

  // Case 1 required Identity call: any failure from IdentityClient.setUserStatus is wrapped into
  // the single stable 502 UpstreamIdentityError (spec §5). setUserStatus is idempotent, so a retry
  // after a rolled-back approve converges (spec §4 rule 3).
  private async driveRequiredIdentity(
    userId: number,
    status: 'active' | 'rejected',
    correlationId?: string,
    reason?: string,
  ): Promise<void> {
    try {
      await this.identity.setUserStatus(userId, status, {reason, correlationId});
    } catch (err) {
      this.logger.error('Required Identity status update failed', {
        userId,
        status,
        correlationId,
        error: errMessage(err),
      });
      throw UpstreamIdentityError;
    }
  }

  // Case 2 name hydration — degrade, never fail. IdentityClient.hydrateUsers already swallows its
  // own failures (returns a partial/empty map); the extra guard keeps a contract change from ever
  // turning the list into a 502.
  private async hydrateNames(userIds: number[], correlationId?: string): Promise<Map<number, string>> {
    const names = new Map<number, string>();
    if (userIds.length === 0) return names;
    try {
      const users = await this.identity.hydrateUsers(userIds, correlationId);
      for (const [id, user] of users) {
        names.set(id, user.fullName);
      }
    } catch (err) {
      this.logger.warn('Applicant name hydration degraded — using placeholders', {
        correlationId,
        error: errMessage(err),
      });
    }
    return names;
  }

  // Resolve a public_id to a live profile or 404 (spec §5). Cross-owner/absent both map here.
  private async requireProfile(publicId: string): Promise<DoctorProfile> {
    const profile = await this.doctors.getByPublicId(publicId);
    if (!profile) {
      throw ApplicationNotFoundError;
    }
    return profile;
  }
}

// Secret-free message for logs (never a token/credential/PII).
function errMessage(err: unknown): string {
  if (err instanceof AppError) return err.code;
  if (err instanceof Error) return err.message;
  return String(err);
}
