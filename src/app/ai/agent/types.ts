// Booking-agent type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/routes).
import type {LlmConversationItem} from '../../../lib/llm-client/types';

// ── Session state (Redis, `agent:sess:<sessionId>`) ───────────────────────────────────────────

// The whole conversation, server-side. It is stored in Redis rather than echoed by the client for
// one reason above all: `grounding` must be OURS. A client that could rewrite the grounding set
// could authorise a booking for any doctor at any time, which is exactly what the set exists to
// prevent (docs/booking-agent/spec.md §6).
export interface AgentSession {
  // The Identity user this session belongs to. Every read re-checks it and 404s on a mismatch — a
  // session id is a bearer-ish string, so it must never be sufficient on its own.
  userId: number;
  // The trimmed turn history handed back to the provider next turn.
  items: LlmConversationItem[];
  // What the model has actually been SHOWN. Nothing outside this may reach a tool or a proposal.
  grounding: AgentGrounding;
  // The live proposal, if the last turn produced one. At most one — a second proposal replaces the
  // first, so a patient can never confirm an offer that scrolled off the conversation.
  proposal: AgentProposal | null;
  createdAtMs: number;
  turns: number;
}

// THE GROUNDING SET (spec §5). Ids and instants the tools handed to the model in THIS session.
// Arrays rather than Sets because the session round-trips through JSON; the lookups are over a
// handful of entries, so the linear scan is free and the serialization stays obvious.
export interface AgentGrounding {
  // doctor_profiles.public_id values returned by `search_doctors`.
  doctorIds: string[];
  // consultation_types.public_id values, each qualified by its doctor — `<doctorId>|<typeId>` — so
  // a type belonging to doctor A can never be proposed against doctor B.
  typeKeys: string[];
  // Slot starts actually OFFERED, as `<doctorId>|<typeId>|<ISO instant>`. A time the model rounded,
  // guessed, or read off a bio is not in here.
  slotKeys: string[];
  // Every fee (minor units) and every ISO instant the tools emitted, for the reply prose scan.
  // Bounded by the loop caps, so it cannot grow without limit.
  quotedPrices: number[];
  quotedInstants: string[];
}

// A server-validated booking offer. Held in the session AND under its own Redis key so the confirm
// endpoint can find it without loading the conversation. Every field here was produced by a real
// read of Care's own tables — none of it is model output.
export interface AgentProposal {
  proposalId: string;
  doctorId: string; // doctor_profiles.public_id
  doctorName: string;
  typeId: string; // consultation_types.public_id
  typeName: string;
  startsAt: string; // ISO-8601 UTC
  endsAt: string; // ISO-8601 UTC
  durationMinutes: number;
  price: number; // minor units
  currency: string;
  doctorTimezone: string;
  createdAtMs: number;
}

// ── Service inputs / outputs ──────────────────────────────────────────────────────────────────

export interface AgentTurnParams {
  userId: number;
  // The patient's role+status from the VERIFIED JWT. Carried through so the confirm path can run
  // booking's own eligibility rules without a second network hop (CLAUDE.md §14).
  status: string;
  role: string;
  message: string;
  sessionId?: string;
  correlationId?: string;
}

export interface AgentTurnResult {
  sessionId: string;
  reply: string;
  proposal: AgentProposal | null;
  // Which tools ran this turn, in order — the client can render "searched doctors, checked
  // availability" and a reviewer can see the loop's shape. Names only, never arguments.
  toolsUsed: string[];
  tokensSpent: number;
}

export interface AgentConfirmParams {
  userId: number;
  status: string;
  role: string;
  sessionId: string;
  proposalId: string;
  correlationId?: string;
}

// ── Tool plumbing ─────────────────────────────────────────────────────────────────────────────

// What a tool needs to run. `userId` comes from the JWT and is NEVER a model argument — the model
// cannot even express "book for someone else", because no tool takes a subject.
export interface AgentToolContext {
  userId: number;
  grounding: AgentGrounding;
  correlationId?: string;
}

// A tool's result, as handed back to the model. `ok:false` is a NORMAL outcome the model reads and
// recovers from (it rephrases, or widens the date range) — a rejected tool call is never an HTTP
// error, because a 500 for "the model passed a bad date" would be absurd.
export type AgentToolResult =
  | {ok: true; data: Record<string, unknown>; proposal?: AgentProposal}
  | {ok: false; error: string};

