import {randomUUID} from 'crypto';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../../lib/di/tokens';
import type {Logger} from '../../../../lib/logger/logger';
import {addTime, toMs, toWallClockParts} from '../../../../pkg/utils/time';
import type {DoctorsDiscoveryService} from '../../../doctors-discovery/service/doctors-discovery.service';
import {DOCTORS_DISCOVERY_TOKENS} from '../../../doctors-discovery/tokens';
import type {ScheduleService} from '../../../schedules/service/schedule.service';
import {SCHEDULES_SERVICE} from '../../../schedules/tokens';
import {
  MAX_DOCTOR_BIO_CHARS,
  MAX_DOCTOR_NAME_CHARS,
  TOOL_NAMES,
  sanitizeUntrusted,
} from '../prompt/booking-agent.prompt';
import type {AgentProposal, AgentToolContext, AgentToolResult} from '../types';

// THE TOOLS (docs/booking-agent/spec.md §5). Three, all READ-ONLY — there is deliberately no fourth
// that writes. Each runs through the SAME domain services the public API uses, so eligibility, the
// never-store-slots computation, the horizon and tz handling are inherited, not re-implemented:
// there is no privileged query path, and nothing the agent sees that the patient could not fetch.
//
// A rejected call returns `{ok:false, error}` — a normal outcome the model recovers from, never an
// HTTP error.
@injectable()
export class AgentToolsService {
  constructor(
    @inject(DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryService) private readonly discovery: DoctorsDiscoveryService,
    @inject(SCHEDULES_SERVICE) private readonly schedules: ScheduleService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async run(name: string, args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolResult> {
    switch (name) {
      case TOOL_NAMES.searchDoctors:
        return this.searchDoctors(args, ctx);
      case TOOL_NAMES.findAvailableSlots:
        return this.findAvailableSlots(args, ctx);
      case TOOL_NAMES.proposeBooking:
        return this.proposeBooking(args, ctx);
      default:
        // A definition/schema drift. The model recovering gracefully beats a 502.
        this.logger.warn('Booking agent requested an unknown tool', {
          tool: name.slice(0, 40),
          correlationId: ctx.correlationId,
        });
        return {ok: false, error: 'Unknown tool.'};
    }
  }

  // ── search_doctors ────────────────────────────────────────────────────────────────────────
  //
  // NO N+1 (CLAUDE.md §7): FOUR queries regardless of how many doctors come back — one indexed
  // search, one batched `whereIn` for specialties, one for consultation types, one batched Identity
  // hydration. A types read per doctor would be five extra round trips per turn.
  private async searchDoctors(
    args: Record<string, unknown>,
    ctx: AgentToolContext,
  ): Promise<AgentToolResult> {
    const specialty = asOptionalSlug(args['specialty']);
    const language = asOptionalLanguage(args['language']);
    const maxFee = asOptionalPositiveInt(args['maxFee']);

    const page = await this.discovery.search(
      {
        ...(specialty !== null ? {specialty} : {}),
        ...(language !== null ? {language} : {}),
        ...(maxFee !== null ? {maxFee} : {}),
        limit: MAX_DOCTORS,
      },
      ctx.correlationId,
    );

    if (page.data.length === 0) {
      // An honest empty result, not an error: "no doctor matched" is something the model should
      // say to the patient and then widen the search for.
      return {ok: true, data: {doctors: [], note: 'No doctors matched those filters.'}};
    }

    // ONE batched read for the whole page's offerings.
    const typesByDoctor = await this.schedules.listConsultationTypesForDoctors(
      page.data.map((view) => view.doctor.id),
    );

    const doctors = page.data.map((view) => {
      const types = typesByDoctor.get(view.doctor.id) ?? [];
      // GROUNDING: anything not recorded here cannot be used by a later tool call, full stop.
      ctx.grounding.doctorIds.push(view.doctor.publicId);
      for (const type of types) {
        ctx.grounding.typeKeys.push(`${view.doctor.publicId}|${type.publicId}`);
      }

      return {
        doctorId: view.doctor.publicId,
        // UNTRUSTED — the bio is written by the doctor. Defanged on the same terms as the
        // patient's own message.
        name: sanitizeUntrusted(view.displayName, MAX_DOCTOR_NAME_CHARS),
        bio: view.doctor.bio ? sanitizeUntrusted(view.doctor.bio, MAX_DOCTOR_BIO_CHARS) : null,
        // SLICED, not just mapped. MAX_DOCTORS bounds the doctor count, but nothing bounds a
        // doctor's own specialties or offerings — a doctor with five consultation types and three
        // specialties pushes the payload past the loop's result cap, which then swallows the whole
        // result and makes the model burn its rounds. The caller cannot filter its way out of that,
        // because its filters reduce doctors, not per-doctor size.
        specialties: view.specialties.slice(0, MAX_SPECIALTIES_PER_DOCTOR).map((s) => ({
          slug: s.slug,
          name: sanitizeUntrusted(s.name, MAX_DOCTOR_NAME_CHARS),
        })),
        languages: view.doctor.languages,
        yearsExperience: view.doctor.yearsExperience,
        consultationFee: view.doctor.consultationFee,
        currency: view.doctor.currency,
        timezone: view.doctor.timezone,
        consultationTypes: types.slice(0, MAX_TYPES_PER_DOCTOR).map((type) => ({
          typeId: type.publicId,
          name: sanitizeUntrusted(type.name, MAX_DOCTOR_NAME_CHARS),
          durationMinutes: type.durationMinutes,
          price: type.price,
        })),
      };
    });

    return {ok: true, data: {doctors}};
  }

  // ── find_available_slots ──────────────────────────────────────────────────────────────────
  private async findAvailableSlots(
    args: Record<string, unknown>,
    ctx: AgentToolContext,
  ): Promise<AgentToolResult> {
    const doctorId = asUuid(args['doctorId']);
    const typeId = asUuid(args['typeId']);
    const fromDate = asDate(args['fromDate']);
    const toDate = asDate(args['toDate']);

    if (!doctorId || !typeId || !fromDate || !toDate) {
      return {ok: false, error: 'doctorId and typeId must be ids from search_doctors, and dates must be YYYY-MM-DD.'};
    }
    // THE GROUNDING CHECK. A well-formed UUID the model invented is rejected before it reaches a
    // query. The type is checked AGAINST the doctor, so a real type on the wrong doctor also fails.
    if (!ctx.grounding.doctorIds.includes(doctorId)) {
      return {ok: false, error: 'That doctorId was not returned by search_doctors in this conversation. Search first.'};
    }
    if (!ctx.grounding.typeKeys.includes(`${doctorId}|${typeId}`)) {
      return {ok: false, error: 'That typeId does not belong to that doctor. Use a typeId from that doctor\'s consultationTypes.'};
    }
    // Reject rather than silently shorten the range: a truncated window makes the model tell the
    // patient there is no availability when there is.
    const spanDays = daysBetweenDates(fromDate, toDate);
    if (spanDays === null || spanDays <= 0 || spanDays > MAX_SLOT_DAYS) {
      return {
        ok: false,
        error: `The date range must be between 1 and ${MAX_SLOT_DAYS} days, with toDate after fromDate.`,
      };
    }

    const result = await this.discovery.getSlots(doctorId, {from: fromDate, to: toDate, typeId});

    // Cap what goes back: every slot is prompt tokens on every later call in the turn.
    const slots = result.slots.slice(0, MAX_SLOTS_RETURNED).map((slot) => {
      const startsAt = slot.startsAt.toISOString();
      // The DOCTOR-LOCAL wall clock is rendered HERE, not by the model. A model that converted a
      // UTC instant itself would be stating a time no tool returned — the one thing the design
      // forbids, and the prose scan would then reject its otherwise-correct reply.
      const local = toWallClockParts(slot.startsAt, result.doctorTimezone);
      // GROUNDING: only an OFFERED slot can later be proposed — this is what stops the model
      // rounding "14:47" to "15:00" and booking a time that was never free.
      ctx.grounding.slotKeys.push(`${doctorId}|${typeId}|${startsAt}`);
      ctx.grounding.quotedInstants.push(startsAt);
      return {startsAt, endsAt: slot.endsAt.toISOString(), localDate: local.date, localTime: local.time};
    });

    return {
      ok: true,
      data: {
        doctorId,
        typeId,
        doctorTimezone: result.doctorTimezone,
        durationMinutes: result.durationMinutes,
        slots,
        truncated: result.slots.length > slots.length,
      },
    };
  }

  // ── propose_booking ───────────────────────────────────────────────────────────────────────
  //
  // THE TERMINAL TOOL — and it WRITES NOTHING. It re-reads the doctor and type, re-checks the slot
  // is still free, and returns an offer under a server-generated id. The booking happens only when
  // the patient confirms, through an endpoint with no LLM in its path (spec §2).
  private async proposeBooking(
    args: Record<string, unknown>,
    ctx: AgentToolContext,
  ): Promise<AgentToolResult> {
    const doctorId = asUuid(args['doctorId']);
    const typeId = asUuid(args['typeId']);
    const startsAt = asInstant(args['startsAt']);

    if (!doctorId || !typeId || !startsAt) {
      return {ok: false, error: 'doctorId, typeId and an ISO-8601 startsAt are all required.'};
    }
    if (!ctx.grounding.doctorIds.includes(doctorId) || !ctx.grounding.typeKeys.includes(`${doctorId}|${typeId}`)) {
      return {ok: false, error: 'Use a doctorId and typeId returned by search_doctors in this conversation.'};
    }
    // THE HEADLINE CHECK: the exact instant must be one this session OFFERED. A time the model
    // computed, rounded, or read out of a doctor bio is rejected here, not asked for in the prompt.
    if (!ctx.grounding.slotKeys.includes(`${doctorId}|${typeId}|${startsAt}`)) {
      return {
        ok: false,
        error: 'That start time was not offered by find_available_slots. Call it first and copy a startsAt exactly.',
      };
    }

    // Re-read rather than trust the grounding set's age: an offer that would fail at confirm time
    // is worse than no offer.
    const view = await this.discovery.getPublicDoctor(doctorId, ctx.correlationId);
    const type = await this.schedules.getConsultationType(view.doctor.id, typeId);
    if (!type) {
      return {ok: false, error: 'That consultation type is no longer available.'};
    }

    // Re-verify against a FRESH slot computation. This closes the window between the last
    // `find_available_slots` call and now — someone else may have booked it, and the model would
    // otherwise cheerfully offer a taken slot.
    //
    // THE WINDOW BRACKETS THE INSTANT BY A WHOLE DAY ON EACH SIDE, and that is not padding.
    // `getSlots` interprets its `from`/`to` as calendar dates in the DOCTOR'S timezone, while the
    // slot we are checking is a UTC instant. Deriving the date from `toISOString()` — the UTC
    // calendar day — silently queries the wrong window wherever the two disagree: for a doctor in
    // America/New_York a 20:00 local slot is 00:00Z the NEXT day, so the single-day window began
    // after the slot and this tool answered "that slot has just been taken" for a slot that was
    // free, permanently. Bracketing makes the check tz-agnostic without doing tz math here, and
    // membership is still decided by an EXACT instant comparison, so the wider window cannot admit
    // a slot that was never offered.
    const start = new Date(startsAt);
    const utcDay = start.toISOString().slice(0, 10);
    const fresh = await this.discovery.getSlots(doctorId, {
      from: addDays(utcDay, -1),
      to: addDays(utcDay, 2),
      typeId,
    });
    if (!fresh.slots.some((slot) => slot.startsAt.getTime() === start.getTime())) {
      return {ok: false, error: 'That slot has just been taken. Check availability again.'};
    }

    const proposal: AgentProposal = {
      proposalId: randomUUID(),
      doctorId,
      // Server-authored from a fresh read, never echoed from model arguments — the terms the
      // patient confirms must come from our database, not from the conversation.
      doctorName: sanitizeUntrusted(view.displayName, MAX_DOCTOR_NAME_CHARS),
      typeId,
      typeName: sanitizeUntrusted(type.name, MAX_DOCTOR_NAME_CHARS),
      startsAt,
      endsAt: addTime(type.durationMinutes, 'm', start).toISOString(),
      durationMinutes: type.durationMinutes,
      price: type.price,
      currency: view.doctor.currency,
      doctorTimezone: view.doctor.timezone,
      createdAtMs: Date.now(),
    };
    ctx.grounding.quotedInstants.push(proposal.startsAt, proposal.endsAt);

    return {
      ok: true,
      proposal,
      data: {
        proposalId: proposal.proposalId,
        doctorName: proposal.doctorName,
        typeName: proposal.typeName,
        startsAt: proposal.startsAt,
        durationMinutes: proposal.durationMinutes,
        price: proposal.price,
        currency: proposal.currency,
        doctorTimezone: proposal.doctorTimezone,
        note: 'Offer created. Tell the patient the doctor, time, duration and price, and that they must confirm it.',
      },
    };
  }
}

// Prompt-size decisions, not operational dials — hence constants, not env vars. All three are small
// because everything they admit is re-sent as prompt tokens on every later call in the turn.
const MAX_DOCTORS = 5;
const MAX_SPECIALTIES_PER_DOCTOR = 3;
const MAX_TYPES_PER_DOCTOR = 4;
const MAX_SLOT_DAYS = 7; // tighter than discovery's 14: the model asks for "next week"
const MAX_SLOTS_RETURNED = 20;

// ── Argument coercion ─────────────────────────────────────────────────────────────────────────
//
// The provider already validates against the tool schema under `strict:true`. We validate AGAIN,
// because a provider guarantee is not a security boundary.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function asUuid(value: unknown): string | null {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value.toLowerCase() : null;
}

function asOptionalSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const slug = value.trim().toLowerCase();
  return SLUG_PATTERN.test(slug) && slug.length <= 60 ? slug : null;
}

function asOptionalLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : null;
}

function asOptionalPositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const int = Math.trunc(value);
  return int > 0 ? int : null;
}

function asDate(value: unknown): string | null {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return null;
  return Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()) ? null : value;
}

// Round-tripped through Date so '2026-08-10T09:00:00Z' and '2026-08-10T09:00:00.000Z' produce the
// SAME canonical string. Without this the grounding lookup would be a string comparison against a
// formatting choice, and a correct proposal would be rejected over a missing '.000'.
function asInstant(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// Whole days between two YYYY-MM-DD calendar dates. UTC arithmetic — a pure date bound has no DST
// concern (CLAUDE.md §8: no inline ms math on INSTANTS; these are dates).
function daysBetweenDates(from: string, to: string): number | null {
  const a = new Date(`${from}T00:00:00.000Z`).getTime();
  const b = new Date(`${to}T00:00:00.000Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / toMs(1, 'd'));
}

function addDays(date: string, days: number): string {
  return addTime(days, 'd', new Date(`${date}T00:00:00.000Z`)).toISOString().slice(0, 10);
}
