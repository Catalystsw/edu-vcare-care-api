import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {AppError} from '../../../lib/error/AppError';
import {db} from '../../../lib/knex/knex';
import type {Logger} from '../../../lib/logger/logger';
import {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {ConsultationTypeCreateDto} from '../dto/consultation-type-create.dto';
import type {ConsultationTypeUpdateDto} from '../dto/consultation-type-update.dto';
import type {ScheduleExceptionCreateDto} from '../dto/schedule-exception-create.dto';
import type {ScheduleExceptionQueryDto} from '../dto/schedule-exception-query.dto';
import type {WorkingHoursReplaceDto} from '../dto/working-hours-replace.dto';
import type {ConsultationType} from '../entity/consultation-type.entity';
import type {ScheduleException} from '../entity/schedule-exception.entity';
import type {WorkingHour} from '../entity/working-hour.entity';
import {ExceptionType} from '../enums';
import {
  ConsultationTypeNotFoundError,
  DoctorProfileNotFoundError,
  InvalidScheduleExceptionError,
  InvalidWorkingHoursError,
  ScheduleExceptionNotFoundError,
} from '../errors';
import * as consultationTypeRepo from '../repository/consultation-type.repository';
import * as scheduleExceptionRepo from '../repository/schedule-exception.repository';
import * as workingHourRepo from '../repository/working-hour.repository';
import type {
  ExceptionWindow,
  Page,
  WorkingHourInput,
} from '../types';

const DEFAULT_LIMIT = 20;

// Doctor self-service schedule configuration (spec §3, §4). Owns transactions and business rules;
// throws AppError; returns entities (the controller maps to DTOs). Ownership is resolved
// server-side from the JWT user_id via DoctorsService — there is no way to configure another
// doctor's schedule (spec §4 rule 1). The doctorId-scoped read methods are also the seam the slot
// half of US3 consumes.
@injectable()
export class ScheduleService {
  constructor(
    @inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // ---- Consumer surface (doctorId-scoped; the slot half of US3 depends on these) ----

  // All of a doctor's weekly blocks (spec §4). Unpaginated (bounded per doctor).
  async getWorkingHours(doctorId: number, conn?: Knex): Promise<WorkingHour[]> {
    return workingHourRepo.findByDoctorId(doctorId, conn ?? db);
  }

  // A doctor's exceptions in an optional [from, to) window, cursor-paginated (spec §3).
  async getExceptions(
    doctorId: number,
    window: ExceptionWindow,
    page?: {limit?: number; cursor?: string},
    conn?: Knex,
  ): Promise<Page<ScheduleException>> {
    return scheduleExceptionRepo.listScheduleExceptions(
      doctorId,
      window,
      {limit: page?.limit ?? DEFAULT_LIMIT, cursor: page?.cursor},
      conn ?? db,
    );
  }

  // One consultation type owned by a doctor, addressed by numeric id OR public_id — active only.
  // Nullable (the caller decides how a miss surfaces). Consumed by the slot/booking half.
  async getConsultationType(
    doctorId: number,
    typeIdOrPublicId: string | number,
    conn?: Knex,
  ): Promise<ConsultationType | null> {
    const connection = conn ?? db;
    return typeof typeIdOrPublicId === 'number'
      ? consultationTypeRepo.findByDoctorAndId(doctorId, typeIdOrPublicId, connection)
      : consultationTypeRepo.findByDoctorAndPublicId(doctorId, typeIdOrPublicId, connection);
  }

  // All of a doctor's active types (spec §4). Unpaginated (bounded).
  async listConsultationTypes(doctorId: number, conn?: Knex): Promise<ConsultationType[]> {
    return consultationTypeRepo.findByDoctorId(doctorId, conn ?? db);
  }

  // BATCHED: active types for MANY doctors in one query, grouped by doctor id. The booking agent's
  // `search_doctors` tool needs offerings for a whole page of doctors on every turn; calling
  // `listConsultationTypes` in a loop would be a textbook N+1 on an LLM-driven hot path
  // (CLAUDE.md §7, docs/booking-agent/spec.md §7). A doctor with no active type is simply absent
  // from the map — the caller renders an empty list.
  async listConsultationTypesForDoctors(
    doctorIds: readonly number[],
    conn?: Knex,
  ): Promise<Map<number, ConsultationType[]>> {
    return consultationTypeRepo.findByDoctorIds(doctorIds, conn ?? db);
  }

  // ---- Controller-facing (ownership resolved from JWT user_id) ----

  // GET /doctors/me/working-hours.
  async getMyWorkingHours(userId: number): Promise<WorkingHour[]> {
    const doctorId = await this.requireOwnDoctorId(userId);
    return this.getWorkingHours(doctorId);
  }

  // PUT /doctors/me/working-hours — full, transactional weekly replace (spec §4 rule 5). Validate
  // every item (weekday range is DTO-enforced; time order + no intra-weekday overlap here, rules
  // 2 & 3), then in one service-owned trx wipe the doctor's rows and insert the submitted set. An
  // empty array clears the week.
  async replaceMyWorkingHours(
    userId: number,
    dto: WorkingHoursReplaceDto,
  ): Promise<WorkingHour[]> {
    const doctorId = await this.requireOwnDoctorId(userId);
    const items = this.assertWorkingHours(dto.workingHours);

    const trx = await db.transaction();
    try {
      await workingHourRepo.deleteByDoctorId(doctorId, trx);
      await workingHourRepo.insertMany(doctorId, items, trx);
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw this.mapConstraintViolation(err, InvalidWorkingHoursError);
    }
    // Return the canonical, ordered set from the same seam the reads use.
    return this.getWorkingHours(doctorId);
  }

  // GET /doctors/me/exceptions — cursor-paginated, optional [from, to) window.
  async listMyExceptions(
    userId: number,
    query: ScheduleExceptionQueryDto,
  ): Promise<Page<ScheduleException>> {
    const doctorId = await this.requireOwnDoctorId(userId);
    return this.getExceptions(
      doctorId,
      {from: query.from, to: query.to},
      {limit: query.limit, cursor: query.cursor},
    );
  }

  // POST /doctors/me/exceptions — shape enforced here (rule 4) and by chk_schedule_exceptions_shape.
  async createMyException(
    userId: number,
    dto: ScheduleExceptionCreateDto,
  ): Promise<ScheduleException> {
    const doctorId = await this.requireOwnDoctorId(userId);
    const {startTime, endTime} = this.assertExceptionShape(dto);

    try {
      return await scheduleExceptionRepo.insertScheduleException({
        doctorId,
        date: dto.date,
        type: dto.type,
        startTime,
        endTime,
        reason: dto.reason ?? null,
      });
    } catch (err) {
      throw this.mapConstraintViolation(err, InvalidScheduleExceptionError);
    }
  }

  // DELETE /doctors/me/exceptions/{id} — owner-scoped hard delete; 404 if missing/non-owned
  // (spec §4 rule 7 — never 403).
  async deleteMyException(userId: number, publicId: string): Promise<void> {
    const doctorId = await this.requireOwnDoctorId(userId);
    const deleted = await scheduleExceptionRepo.deleteByPublicId(doctorId, publicId);
    if (deleted === 0) {
      throw ScheduleExceptionNotFoundError;
    }
  }

  // GET /doctors/me/consultation-types.
  async listMyConsultationTypes(userId: number): Promise<ConsultationType[]> {
    const doctorId = await this.requireOwnDoctorId(userId);
    return this.listConsultationTypes(doctorId);
  }

  // POST /doctors/me/consultation-types — duration>0/price>=0 are DTO- and DB-enforced (rule 6).
  async createMyConsultationType(
    userId: number,
    dto: ConsultationTypeCreateDto,
  ): Promise<ConsultationType> {
    const doctorId = await this.requireOwnDoctorId(userId);
    return consultationTypeRepo.insertConsultationType({
      doctorId,
      name: dto.name,
      durationMinutes: dto.durationMinutes,
      price: dto.price,
    });
  }

  // PATCH /doctors/me/consultation-types/{id} — owner-scoped partial update; 404 if missing or
  // non-owned (spec §4 rule 8). Privileged fields do not exist on the DTO.
  async updateMyConsultationType(
    userId: number,
    publicId: string,
    dto: ConsultationTypeUpdateDto,
  ): Promise<ConsultationType> {
    const doctorId = await this.requireOwnDoctorId(userId);

    const existing = await consultationTypeRepo.findByDoctorAndPublicId(doctorId, publicId);
    if (!existing) {
      throw ConsultationTypeNotFoundError;
    }

    const patch: {name?: string; durationMinutes?: number; price?: number} = {};
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.durationMinutes !== undefined) patch.durationMinutes = dto.durationMinutes;
    if (dto.price !== undefined) patch.price = dto.price;

    if (Object.keys(patch).length === 0) {
      throw new AppError('ValidationError', 400, 'At least one field is required');
    }

    return consultationTypeRepo.updateConsultationType(existing.id, patch);
  }

  // ---- internals ----

  // Ownership resolver: load the caller's own doctor_profile id by JWT user_id or 404 (rule 1).
  private async requireOwnDoctorId(userId: number): Promise<number> {
    const profile = await this.doctors.getProfileByUserId(userId);
    if (!profile) {
      throw DoctorProfileNotFoundError;
    }
    return profile.id;
  }

  // Validate the submitted weekly blocks (rules 2 & 3): endTime > startTime per block and no two
  // blocks overlapping on the same weekday (touching endpoints allowed). Weekday range is already
  // DTO-enforced; re-checked defensively. Returns the plain input the repo bulk-inserts.
  private assertWorkingHours(items: {weekday: number; startTime: string; endTime: string}[]): WorkingHourInput[] {
    for (const item of items) {
      if (item.weekday < 0 || item.weekday > 6) {
        throw InvalidWorkingHoursError;
      }
      if (item.endTime <= item.startTime) {
        throw InvalidWorkingHoursError; // rule 2
      }
    }

    // rule 3 — no overlap within a weekday. HH:MM strings compare lexicographically.
    const byWeekday = new Map<number, {startTime: string; endTime: string}[]>();
    for (const item of items) {
      const blocks = byWeekday.get(item.weekday) ?? [];
      blocks.push({startTime: item.startTime, endTime: item.endTime});
      byWeekday.set(item.weekday, blocks);
    }
    for (const blocks of byWeekday.values()) {
      const sorted = [...blocks].sort((a, b) => a.startTime.localeCompare(b.startTime));
      for (let i = 1; i < sorted.length; i++) {
        // Overlap iff the previous block ends strictly after this one starts (touching is fine).
        if (sorted[i - 1].endTime > sorted[i].startTime) {
          throw InvalidWorkingHoursError;
        }
      }
    }

    return items.map((item) => ({
      weekday: item.weekday,
      startTime: item.startTime,
      endTime: item.endTime,
    }));
  }

  // Validate the exception shape (rule 4). custom_hours ⇒ both times present + endTime > startTime;
  // day_off ⇒ neither. Returns the normalized times (null for day_off).
  private assertExceptionShape(dto: ScheduleExceptionCreateDto): {
    startTime: string | null;
    endTime: string | null;
  } {
    const start = dto.startTime ?? null;
    const end = dto.endTime ?? null;

    if (dto.type === ExceptionType.CustomHours) {
      if (start === null || end === null || end <= start) {
        throw InvalidScheduleExceptionError;
      }
      return {startTime: start, endTime: end};
    }

    // day_off — neither time allowed.
    if (start !== null || end !== null) {
      throw InvalidScheduleExceptionError;
    }
    return {startTime: null, endTime: null};
  }

  // The DB CHECKs (weekday/time-order/shape) are the backstop; a violation (pg 23514) becomes the
  // friendly 400, never a 500 (spec §2). Any other error propagates unchanged.
  private mapConstraintViolation(err: unknown, mapped: AppError): AppError | unknown {
    if (typeof err === 'object' && err !== null && (err as {code?: string}).code === '23514') {
      return mapped;
    }
    return err;
  }
}
