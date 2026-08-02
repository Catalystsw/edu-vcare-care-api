// Booking-agent type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/routes).
import type {LlmConversationItem} from '../../../lib/llm-client/types';

// ── Session state (Redis, `agent:sess:<sessionId>`) ───────────────────────────────────────────

// The whole conversation, server-side. Stored in Redis rather than echoed by the client because
// `grounding` must be OURS: a client that could rewrite it could authorise any booking (spec §6).
export interface AgentSession {
  // Re-checked on every read (404 on mismatch): a session id must never be sufficient on its own.
  userId: number;
  // The trimmed turn history handed back to the provider next turn.
  items: LlmConversationItem[];
  // What the model has actually been SHOWN. Nothing outside this may reach a tool or a proposal.
  grounding: AgentGrounding;
  // At most one — a new offer replaces the old, so a patient cannot confirm one that scrolled off.
  proposal: AgentProposal | null;
  createdAtMs: number;
  turns: number;
}

// THE GROUNDING SET (spec §5) — ids and instants the tools handed the model in THIS session.
// Arrays, not Sets: the session round-trips through JSON and the lookups are over a handful of
// entries.
export interface AgentGrounding {
  // doctor_profiles.public_id values returned by `search_doctors`.
  doctorIds: string[];
  // consultation_types.public_id values, each qualified by its doctor — `<doctorId>|<typeId>` — so
  // a type belonging to doctor A can never be proposed against doctor B.
  typeKeys: string[];
  // Slot starts actually OFFERED, as `<doctorId>|<typeId>|<ISO instant>`. A time the model rounded,
  // guessed, or read off a bio is not in here.
  slotKeys: string[];
  // Times the tools actually emitted — the ISO instant and the doctor-local `HH:MM` — checked
  // against the reply prose. Trimmed on save, since the loop caps bound a TURN, not a session.
  quotedInstants: string[];
  quotedLocalTimes: string[];
}

// A server-validated offer, held in the session AND under its own Redis key so confirm never loads
// the conversation. Every field came from a real read of Care's tables — none is model output.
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
  // From the VERIFIED JWT, so confirm runs booking's eligibility rules without a second hop.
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
  // Names only, in call order — enough to render "searched doctors, checked availability".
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

// Deliberately carries no acting user: the tools read only the public discovery surface, and no
// tool schema takes a subject, so the model cannot express "act as someone else".
export interface AgentToolContext {
  grounding: AgentGrounding;
  correlationId?: string;
}

// `ok:false` is a NORMAL outcome the model recovers from, never an HTTP error.
export type AgentToolResult =
  | {ok: true; data: Record<string, unknown>; proposal?: AgentProposal}
  | {ok: false; error: string};

