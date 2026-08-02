import {randomUUID} from 'crypto';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../../lib/di/tokens';
import type {Logger} from '../../../../lib/logger/logger';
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

// THE TOOLS (docs/booking-agent/spec.md §5). Three of them, all READ-ONLY: none of these methods
// writes a row, and there is deliberately no fourth that does. The model's most privileged action
// is producing an OFFER the patient must confirm through a separate authenticated endpoint.
//
// Every tool runs through the SAME domain services the public API uses — DoctorsDiscoveryService
// and ScheduleService — so doctor eligibility (verified + accepting + not soft-deleted), the
// never-store-slots computation, the booking horizon and the tz handling are inherited rather than
// re-implemented. There is no privileged query path here, and nothing the agent can see that an
// authenticated patient could not already fetch themselves.
//
// A rejected call returns `{ok:false, error}` — a NORMAL outcome the model reads and recovers from
// by rephrasing or widening a date range. It is never an HTTP error: a 500 because the model passed
// a malformed date would be absurd.
@injectable()
export class AgentToolsService {
  constructor(
    @inject(DOCTORS_DISCOVERY_TOKENS.DoctorsDiscoveryService) private readonly discovery: DoctorsDiscoveryService,
    @inject(SCHEDULES_SERVICE) private readonly schedules: ScheduleService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // Dispatch by name. An unknown name is a tool error rather than a throw — the provider only ever
  // emits names we defined, so reaching this branch means a schema/definition drift, and the model
  // recovering gracefully beats a 502.
  async run(name: string, args: Record<string, unknown>, ctx: AgentToolContext): Promise<AgentToolResult> {
    switch (name) {
      case TOOL_NAMES.searchDoctors:
        return this.searchDoctors(args, ctx);
      case TOOL_NAMES.findAvailableSlots:
        return this.findAvailableSlots(args, ctx);
      case TOOL_NAMES.proposeBooking:
        return this.proposeBooking(args, ctx);
      default:
        this.logger.warn('Booking agent requested an unknown tool', {
          tool: name.slice(0, 40),
          correlationId: ctx.correlationId,
        });
        return {ok: false, error: 'Unknown tool.'};
    }
  }

  // ── search_doctors ────────────────────────────────────────────────────────────────────────
  //
  // NO N+1 (CLAUDE.md §7, spec §7). The whole tool is FOUR queries regardless of how many doctors
  // come back: one index-backed search, one batched `whereIn` for specialties, one batched
  // `whereIn` for consultation types, and one batched Identity hydration. Written naively — a
  // types read per doctor — this would be five extra round trips on a path the model may hit
  // several times in a single turn.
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
      // GROUNDING: record everything we are about to show the model. Anything not recorded here
      // cannot be used by a later tool call, full stop.
      ctx.grounding.doctorIds.push(view.doctor.publicId);
      for (const type of types) {
        ctx.grounding.typeKeys.push(`${view.doctor.publicId}|${type.publicId}`);
        ctx.grounding.quotedPrices.push(type.price);
      }
      ctx.grounding.quotedPrices.push(view.doctor.consultationFee);

      return {
        doctorId: view.doctor.publicId,
        // UNTRUSTED: the display name comes from Identity and the bio is written by the doctor.
        // Both are defanged and capped on the same terms as the patient's own message.
        name: sanitizeUntrusted(view.displayName, MAX_DOCTOR_NAME_CHARS),
        bio: view.doctor.bio ? sanitizeUntrusted(view.doctor.bio, MAX_DOCTOR_BIO_CHARS) : null,
        specialties: view.specialties.map((s) => ({slug: s.slug, name: s.name})),
        languages: view.doctor.languages,
        yearsExperience: view.doctor.yearsExperience,
        consultationFee: view.doctor.consultationFee,
        currency: view.doctor.currency,
        timezone: view.doctor.timezone,
        consultationTypes: types.map((type) => ({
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
    // THE GROUNDING CHECK. A well-formed UUID the model invented is rejected HERE, before it can
    // reach a query — the pattern the ICD-10 RAG layer established. The type is checked against the
    // doctor, so a type belonging to another doctor is rejected even though both ids are real.
    if (!ctx.grounding.doctorIds.includes(doctorId)) {
      return {ok: false, error: 'That doctorId was not returned by search_doctors in this conversation. Search first.'};
    }
    if (!ctx.grounding.typeKeys.includes(`${doctorId}|${typeId}`)) {
      return {ok: false, error: 'That typeId does not belong to that doctor. Use a typeId from that doctor\'s consultationTypes.'};
    }
    // The model asks for "the next few weeks"; the window cap is what keeps the tool inside the
    // turn's latency budget. Rejecting is better than silently truncating — a silently shortened
    // range makes the model tell the patient there is no availability when there is.
    const spanDays = daysBetweenDates(fromDate, toDate);
    if (spanDays === null || spanDays <= 0 || spanDays > MAX_SLOT_DAYS) {
      return {
        ok: false,
        error: `The date range must be between 1 and ${MAX_SLOT_DAYS} days, with toDate after fromDate.`,
      };
    }

    const result = await this.discovery.getSlots(doctorId, {from: fromDate, to: toDate, typeId});

    // Cap what goes back to the model: a 7-day window at 30-minute slices is over a hundred
    // entries, and every one of them is prompt tokens on EVERY subsequent call in the turn.
    const slots = result.slots.slice(0, MAX_SLOTS_RETURNED).map((slot) => {
      const startsAt = slot.startsAt.toISOString();
      // GROUNDING: only a slot we actually OFFERED can later be proposed. This is what stops the
      // model rounding "14:47" to "15:00" and booking a time that was never free.
      ctx.grounding.slotKeys.push(`${doctorId}|${typeId}|${startsAt}`);
      ctx.grounding.quotedInstants.push(startsAt);
      return {startsAt, endsAt: slot.endsAt.toISOString()};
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
  // THE TERMINAL TOOL — and it WRITES NOTHING. It re-reads the doctor and the type, re-checks that
  // the slot is genuinely still free, and returns an offer keyed by a server-generated id. The
  // booking itself happens only when the patient confirms, through a separate endpoint that has no
  // LLM in its path at all (spec §2).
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
    // computed, rounded, or read out of a doctor bio is rejected here — which is why no prompt rule
    // about "only use real slots" is load-bearing.
    if (!ctx.grounding.slotKeys.includes(`${doctorId}|${typeId}|${startsAt}`)) {
      return {
        ok: false,
        error: 'That start time was not offered by find_available_slots. Call it first and copy a startsAt exactly.',
      };
    }

    // Re-read rather than trust the grounding set's age: eligibility and the type can change
    // between the search and the proposal, and showing a patient an offer that would fail at
    // confirm time is worse than showing them nothing.
    const view = await this.discovery.getPublicDoctor(doctorId, ctx.correlationId);
    const type = await this.schedules.getConsultationType(view.doctor.id, typeId);
    if (!type) {
      return {ok: false, error: 'That consultation type is no longer available.'};
    }

    // Re-verify against a FRESH slot computation for that single day. This closes the window
    // between the last `find_available_slots` call and now — someone else may have booked it, and
    // the model would otherwise cheerfully offer a taken slot.
    const start = new Date(startsAt);
    const day = start.toISOString().slice(0, 10);
    const fresh = await this.discovery.getSlots(doctorId, {
      from: day,
      to: addDays(day, 1),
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
      endsAt: new Date(start.getTime() + type.durationMinutes * 60_000).toISOString(),
      durationMinutes: type.durationMinutes,
      price: type.price,
      currency: view.doctor.currency,
      doctorTimezone: view.doctor.timezone,
      createdAtMs: Date.now(),
    };
    ctx.grounding.quotedPrices.push(proposal.price);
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

// Plain CONSTANTS, not env vars — none of these is an operational dial, and every one of them is a
// prompt-size decision rather than a deployment one.
//
// MAX_DOCTORS is small because every extra doctor is prompt tokens on EVERY remaining model call in
// the turn, and a patient cannot meaningfully choose between twenty. MAX_SLOT_DAYS is tighter than
// discovery's 14 for the same reason plus latency: the model asks for "next week".
const MAX_DOCTORS = 5;
const MAX_SLOT_DAYS = 7;

// A 7-day window at 15-minute granularity can exceed 200 slots. The model needs enough to offer a
// real choice, not the whole calendar — and every slot beyond this is pure prompt cost on every
// remaining call in the turn.
const MAX_SLOTS_RETURNED = 40;

// ── Argument coercion ─────────────────────────────────────────────────────────────────────────
//
// The provider validates arguments against the tool's JSON Schema under `strict:true`. We validate
// them AGAIN here, because a provider guarantee is not a security boundary — these values reach
// domain services and, indirectly, SQL.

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
  return Math.round((b - a) / 86_400_000);
}

function addDays(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
