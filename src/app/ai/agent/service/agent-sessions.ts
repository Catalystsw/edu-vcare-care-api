import {randomUUID} from 'crypto';
import type {Logger} from '../../../../lib/logger/logger';
import {redis} from '../../../../lib/redis/redis';
import {withTimeout} from '../../../../pkg/utils/promise';
import {toMs, toSeconds} from '../../../../pkg/utils/time';
import {AgentSessionNotFoundError, AgentUnavailableError} from '../errors';
import type {LlmConversationItem} from '../../../../lib/llm-client/types';
import type {AgentGrounding, AgentProposal, AgentSession} from '../types';

// The booking agent's ONLY Redis seam (spec §6). Two key families:
//
//   agent:sess:<sessionId>   the conversation — history + grounding set + live proposal
//   agent:prop:<proposalId>  the proposal alone, so the CONFIRM path never deserializes
//                            model-influenced history: it reads a server-authored record and books
//
// FAIL CLOSED on every read and write: a session that cannot be loaded is one whose grounding set
// cannot be trusted, so a Redis outage is a 503, never a fresh ungrounded conversation.
const SESSION_PREFIX = 'agent:sess:';
const PROPOSAL_PREFIX = 'agent:prop:';

// `ioredis` queues commands and retries the CONNECTION when Redis is down, so an unbounded await
// would hang for tens of seconds rather than fail. Same ceiling as the AI spend guard.
const REDIS_OP_TIMEOUT_MS = toMs(1, 's');

// How many spoken items survive into the next turn — twelve exchanges, far more than a booking chat
// needs, and cheap now that tool payloads are not among them.
const MAX_HISTORY_ITEMS = 24;

// The loop caps bound a TURN, not a session: one turn can add hundreds of slot keys, and a 30-minute
// session at 6 turns/minute would otherwise accumulate tens of thousands — a multi-megabyte Redis
// value rewritten every turn, scanned linearly on every grounding check. Keep the most recent
// entries; an id the patient has moved on from is not one they will confirm.
const MAX_GROUNDING_ENTRIES = 400;

function trimGrounding(g: AgentGrounding): AgentGrounding {
  const tail = <T>(xs: T[]): T[] => (xs.length > MAX_GROUNDING_ENTRIES ? xs.slice(-MAX_GROUNDING_ENTRIES) : xs);
  return {
    doctorIds: tail(g.doctorIds),
    typeKeys: tail(g.typeKeys),
    slotKeys: tail(g.slotKeys),
    quotedInstants: tail(g.quotedInstants),
  };
}

// Persist ONLY the spoken turns. Tool calls and their results are per-turn scratch: the GROUNDING
// SET carries every id forward, so replaying raw tool payloads into later turns buys nothing and
// costs a great deal — they dominate the prompt, they are re-sent on every call of every subsequent
// turn (which is what made the token reservation impossible to bound), and a `slice()` that lands
// between a `tool_call` and its `tool_result` produces a history the provider rejects outright.
// Dropping them removes all three problems at once.
function spokenTurnsOnly(items: LlmConversationItem[]): LlmConversationItem[] {
  return items
    .filter((item) => item.kind === 'user' || item.kind === 'assistant')
    .slice(-MAX_HISTORY_ITEMS);
}

// Constants, not env vars: a booking chat is dead long before 30 minutes, and a 10-minute-old offer
// is more likely stale than useful. The confirm path re-validates either way.
const SESSION_TTL_SEC = toSeconds(30, 'm');
const PROPOSAL_TTL_SEC = toSeconds(10, 'm');

// Plain collaborator, not a DI singleton: no state, one consumer.
export class AgentSessions {
  constructor(private readonly logger: Logger) {}

  // A brand-new conversation. Nothing is written until `save` — an empty session that the turn
  // never completes should leave no trace.
  create(userId: number): AgentSession {
    return {
      userId,
      items: [],
      grounding: {doctorIds: [], typeKeys: [], slotKeys: [], quotedInstants: []},
      proposal: null,
      createdAtMs: Date.now(),
      turns: 0,
    };
  }

  newSessionId(): string {
    return randomUUID();
  }

  // Load a session and PROVE it belongs to the caller. Unknown, expired and foreign all raise the
  // SAME 404 — a 403 for "exists but not yours" would confirm a guessed id is live (CLAUDE.md §15).
  async load(sessionId: string, userId: number): Promise<AgentSession> {
    let raw: string | null;
    try {
      raw = await withTimeout(redis.get(`${SESSION_PREFIX}${sessionId}`), REDIS_OP_TIMEOUT_MS);
    } catch (err) {
      // FAIL CLOSED — see the file header. Never fall back to a fresh session.
      this.logger.error('Agent session read failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw AgentSessionNotFoundError;
    }
    if (!raw) throw AgentSessionNotFoundError;

    const session = this.parseSession(raw);
    if (!session || session.userId !== userId) throw AgentSessionNotFoundError;
    return session;
  }

  // Persist the session, trimming BOTH history and the grounding set. The TTL is refreshed on
  // every save.
  async save(sessionId: string, session: AgentSession): Promise<void> {
    const trimmed: AgentSession = {
      ...session,
      items: spokenTurnsOnly(session.items),
      grounding: trimGrounding(session.grounding),
    };
    try {
      await withTimeout(
        redis.set(
          `${SESSION_PREFIX}${sessionId}`,
          JSON.stringify(trimmed),
          'EX',
          SESSION_TTL_SEC,
        ),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (err) {
      // Also fail-closed: silently dropping the write would hand the client a sessionId that
      // resolves to nothing, and every follow-up message would restart the conversation while
      // still costing a full turn.
      this.logger.error('Agent session write failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw AgentSessionNotFoundError;
    }
  }

  // Owner-bound, under the SHORT proposal TTL — "the chat is open" and "the offer is good" are
  // different questions.
  async saveProposal(userId: number, proposal: AgentProposal): Promise<void> {
    try {
      await withTimeout(
        redis.set(
          `${PROPOSAL_PREFIX}${proposal.proposalId}`,
          JSON.stringify({userId, proposal}),
          'EX',
          PROPOSAL_TTL_SEC,
        ),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (err) {
      // 503, NOT the session 404: this happens after a successful, already-paid-for turn, and
      // telling the client its conversation does not exist would be a lie.
      this.logger.error('Agent proposal write failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw AgentUnavailableError;
    }
  }

  // Read a proposal, proving ownership. Returns null for missing/expired/foreign — the caller maps
  // all three to one 404, same reasoning as `load`.
  async loadProposal(proposalId: string, userId: number): Promise<AgentProposal | null> {
    let raw: string | null;
    try {
      raw = await withTimeout(redis.get(`${PROPOSAL_PREFIX}${proposalId}`), REDIS_OP_TIMEOUT_MS);
    } catch (err) {
      this.logger.error('Agent proposal read failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw) as {userId?: unknown; proposal?: AgentProposal};
      if (typeof parsed.userId !== 'number' || parsed.userId !== userId) return null;
      return parsed.proposal ?? null;
    } catch {
      return null;
    }
  }

  // Best-effort: the real double-book defence is the exclusion constraint plus strict idempotency,
  // so a failed delete costs a redundant 409, never a duplicate consultation.
  async consumeProposal(proposalId: string): Promise<void> {
    try {
      await withTimeout(redis.del(`${PROPOSAL_PREFIX}${proposalId}`), REDIS_OP_TIMEOUT_MS);
    } catch (err) {
      this.logger.warn('Agent proposal delete failed (best-effort)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Shape check, not a bare cast: a truncated entry must degrade to "no session" rather than yield
  // a session with an undefined grounding set, which would silently disable every grounding check.
  private parseSession(raw: string): AgentSession | null {
    try {
      const value = JSON.parse(raw) as Partial<AgentSession>;
      if (typeof value.userId !== 'number' || !Array.isArray(value.items)) return null;
      const g = value.grounding;
      if (
        !g ||
        !Array.isArray(g.doctorIds) ||
        !Array.isArray(g.typeKeys) ||
        !Array.isArray(g.slotKeys) ||
        !Array.isArray(g.quotedInstants)
      ) {
        return null;
      }
      return {
        userId: value.userId,
        items: value.items,
        grounding: g,
        proposal: value.proposal ?? null,
        createdAtMs: value.createdAtMs ?? Date.now(),
        turns: value.turns ?? 0,
      };
    } catch {
      return null;
    }
  }
}
