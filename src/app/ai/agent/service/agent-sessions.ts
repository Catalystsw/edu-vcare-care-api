import {randomUUID} from 'crypto';
import type {Logger} from '../../../../lib/logger/logger';
import {redis} from '../../../../lib/redis/redis';
import {withTimeout} from '../../../../pkg/utils/promise';
import {toMs, toSeconds} from '../../../../pkg/utils/time';
import {AgentSessionNotFoundError} from '../errors';
import type {AgentProposal, AgentSession} from '../types';

// The booking agent's ONLY Redis seam (docs/booking-agent/spec.md §6). Two key families:
//
//   agent:sess:<sessionId>      the whole conversation (history + grounding set + live proposal)
//   agent:prop:<proposalId>     the live proposal alone, so the CONFIRM endpoint can find it
//                               without loading — or being able to mutate — the conversation
//
// The proposal is stored TWICE on purpose. The confirm path is the security-critical one, and
// giving it its own narrow key means it never deserializes model-influenced conversation history at
// all: it reads a small, fully server-authored record, checks the owner, and books.
//
// FAIL CLOSED on every read and write. A session that cannot be loaded is a session whose grounding
// set cannot be trusted, and an agent running without a grounding set is exactly the thing this
// module exists to prevent — so a Redis outage is a 503, never a fresh ungrounded conversation.
const SESSION_PREFIX = 'agent:sess:';
const PROPOSAL_PREFIX = 'agent:prop:';

// Same ceiling and same reasoning as the AI spend guard: `ioredis` queues commands and retries the
// CONNECTION when Redis is unreachable, so an unbounded await would hang the request for tens of
// seconds instead of failing. A healthy Redis answers in ~1ms.
const REDIS_OP_TIMEOUT_MS = toMs(1, 's');

// How many conversation items survive into the next turn. A booking chat needs the last few
// exchanges, not all of them: an unbounded history would grow the prompt (and the per-turn cost)
// without bound, and the grounding set — not the transcript — is what carries the ids forward.
const MAX_HISTORY_ITEMS = 24;

// Two TTLs, as plain CONSTANTS rather than env vars: neither is an operational dial. A booking chat
// is dead long before 30 minutes, and an offer that has been sitting for 10 is more likely stale
// than useful — the confirm path re-validates it either way.
const SESSION_TTL_SEC = toSeconds(30, 'm');
const PROPOSAL_TTL_SEC = toSeconds(10, 'm');

// Plain collaborator, not a DI singleton: it holds no state of its own and is used by exactly one
// service, so a token and a container binding would be pure ceremony.
export class AgentSessions {
  constructor(private readonly logger: Logger) {}

  // A brand-new conversation. Nothing is written until `save` — an empty session that the turn
  // never completes should leave no trace.
  create(userId: number): AgentSession {
    return {
      userId,
      items: [],
      grounding: {doctorIds: [], typeKeys: [], slotKeys: [], quotedPrices: [], quotedInstants: []},
      proposal: null,
      createdAtMs: Date.now(),
      turns: 0,
    };
  }

  newSessionId(): string {
    return randomUUID();
  }

  // Load a session and PROVE it belongs to the caller. An unknown id, an expired id and someone
  // else's id all raise the SAME 404 — a distinct 403 for "exists but not yours" would confirm to
  // an attacker that a guessed session id is live (CLAUDE.md §15).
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

  // Persist the session, trimming history to the tail. The TTL is REFRESHED on every save, so an
  // active conversation stays alive and an abandoned one expires on its own.
  async save(sessionId: string, session: AgentSession): Promise<void> {
    const trimmed: AgentSession = {
      ...session,
      items: session.items.slice(-MAX_HISTORY_ITEMS),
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

  // Store a proposal under its own key, owner-bound, with the SHORT proposal TTL — deliberately
  // independent of the session TTL, because "the chat is still open" and "this offer is still
  // good" are different questions with different answers.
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
      this.logger.error('Agent proposal write failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw AgentSessionNotFoundError;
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

  // Consume a proposal so one offer can be confirmed exactly once. Best-effort: the real
  // double-book defence is booking's own exclusion constraint plus strict idempotency on the route,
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

  // Parse with a shape check rather than a bare cast: the value round-trips through Redis, so a
  // truncated or hand-edited entry must degrade to "no session" instead of producing a session
  // object with an undefined grounding set — which would silently disable every grounding check.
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
        !Array.isArray(g.quotedPrices) ||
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
