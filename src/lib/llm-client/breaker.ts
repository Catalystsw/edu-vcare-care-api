import {logger} from '../logger/logger';
import {redis} from '../redis/redis';
import {withTimeout} from '../../pkg/utils/promise';
import {toMs} from '../../pkg/utils/time';
import type {BreakerMirror, BreakerSnapshot, BreakerState} from './types';

// Consecutive-failure circuit breaker for the provider seam (ai spec §4.4).
//
// Trips on AVAILABILITY failures only — transport, timeout, 5xx, 429. A refusal, an `incomplete`
// response and schema-invalid output do NOT count: those mean the provider is healthy and answering,
// so tripping on them would take the feature down over a prompt problem.
//
// State lives in-process AND is mirrored to Redis (`ai:breaker:state`, TTL = the cooldown) so every
// instance shares one view of "open" instead of each discovering the outage separately. Redis being
// unavailable degrades to the in-process breaker — it never fails a request by itself.
export const BREAKER_THRESHOLD = 5;
export const BREAKER_COOLDOWN_MS = toMs(30, 's');
export const BREAKER_MAX_COOLDOWN_MS = toMs(5, 'm');
const BREAKER_KEY = 'ai:breaker:state';
// Hard ceiling on any mirror operation. `ioredis` queues commands and retries the CONNECTION when
// Redis is unreachable, so an unbounded `await` here would let a Redis outage add tens of seconds to
// every AI request. A healthy GET answers in ~1ms, so this is a ceiling, not a normal-path cost.
const MIRROR_OP_TIMEOUT_MS = toMs(1, 's');

export class LlmBreaker {
  private state: BreakerState = 'closed';
  private consecutiveFailures = 0;
  private cooldownMs = BREAKER_COOLDOWN_MS;
  private openUntilMs: number | null = null;
  // True while the single half-open probe is in flight, so exactly one request probes the provider.
  private probeInFlight = false;

  // May this request call the provider? Closed ⇒ yes. Open and still cooling ⇒ no. Open and cooled
  // ⇒ transition to half-open and let exactly ONE probe through. Half-open with a probe already in
  // flight ⇒ no (a thundering herd against a recovering provider is how you re-break it).
  async allow(): Promise<boolean> {
    // Pick up another instance's open state before deciding (best-effort).
    if (this.state === 'closed') await this.syncFromMirror();

    const now = Date.now();

    if (this.state === 'open') {
      if (this.openUntilMs !== null && now < this.openUntilMs) return false;
      this.state = 'half_open';
      this.probeInFlight = true;
      return true;
    }

    if (this.state === 'half_open') {
      if (this.probeInFlight) return false;
      this.probeInFlight = true;
      return true;
    }

    return true;
  }

  // Is the breaker currently OPEN AND STILL COOLING? A read-only probe that consults the Redis
  // mirror but consumes NO half-open probe slot, so the service can check the breaker BEFORE
  // reserving tokens and an open breaker never touches the budget (ai spec §4.4, §7.3).
  //
  // Returns false once the cooldown has elapsed — at that point `allow()` is entitled to send the
  // single half-open probe, so the request should proceed.
  async isOpen(): Promise<boolean> {
    if (this.state === 'closed') await this.syncFromMirror();
    if (this.state !== 'open') return false;
    return this.openUntilMs !== null && Date.now() < this.openUntilMs;
  }

  // The provider answered (ok / refused / incomplete / unusable-but-served). Close and reset:
  // the failure counter is CONSECUTIVE, so any success clears it, and the cooldown resets to the
  // base value so a later outage starts from 30s rather than an inherited 5 minutes.
  async onSuccess(): Promise<void> {
    const wasOpen = this.state !== 'closed';
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.cooldownMs = BREAKER_COOLDOWN_MS;
    this.openUntilMs = null;
    this.probeInFlight = false;
    if (wasOpen) await this.clearMirror();
  }

  // An AVAILABILITY failure. A failed half-open probe re-opens immediately with the cooldown
  // doubled (capped at 5 minutes); otherwise we open once the consecutive count hits the threshold.
  async onAvailabilityFailure(): Promise<void> {
    this.consecutiveFailures += 1;

    if (this.state === 'half_open') {
      this.probeInFlight = false;
      this.cooldownMs = Math.min(this.cooldownMs * 2, BREAKER_MAX_COOLDOWN_MS);
      await this.open();
      return;
    }

    if (this.consecutiveFailures >= BREAKER_THRESHOLD) {
      await this.open();
    }
  }

  // Neither a success nor an availability failure — a DETERMINISTIC provider rejection (bad key,
  // unknown model, invalid schema). It says nothing about availability, so the consecutive-failure
  // counter is left alone; we only release the half-open probe slot so the breaker cannot wedge
  // half-open forever waiting for a probe that already came back.
  onNeutral(): void {
    if (this.state === 'half_open') this.probeInFlight = false;
  }

  // Read-only snapshot for the runbook + logs (never /api/health — ai spec §13.3).
  snapshot(): BreakerSnapshot {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      cooldownMs: this.cooldownMs,
      openUntilMs: this.openUntilMs,
    };
  }

  private async open(): Promise<void> {
    this.state = 'open';
    this.openUntilMs = Date.now() + this.cooldownMs;
    this.probeInFlight = false;
    // Counters only — no request content of any kind (CLAUDE.md §8).
    logger.warn('LLM circuit breaker opened', {
      consecutiveFailures: this.consecutiveFailures,
      cooldownMs: this.cooldownMs,
    });
    await this.writeMirror();
  }

  // Adopt a peer instance's open state. A Redis failure or a corrupt entry is a no-op: the
  // in-process breaker remains authoritative for this instance.
  private async syncFromMirror(): Promise<void> {
    try {
      const raw = await withTimeout(redis.get(BREAKER_KEY), MIRROR_OP_TIMEOUT_MS);
      if (!raw) return;
      const mirror = JSON.parse(raw) as BreakerMirror;
      if (typeof mirror.openUntilMs !== 'number' || mirror.openUntilMs <= Date.now()) return;
      this.state = 'open';
      this.openUntilMs = mirror.openUntilMs;
      this.cooldownMs =
        typeof mirror.cooldownMs === 'number' && mirror.cooldownMs > 0
          ? Math.min(mirror.cooldownMs, BREAKER_MAX_COOLDOWN_MS)
          : this.cooldownMs;
    } catch (err) {
      logger.warn('LLM breaker mirror read failed; using in-process state', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async writeMirror(): Promise<void> {
    const mirror: BreakerMirror = {
      openUntilMs: this.openUntilMs ?? Date.now(),
      cooldownMs: this.cooldownMs,
    };
    try {
      // TTL == the cooldown, so the shared "open" view expires exactly when this instance would
      // move to half-open — no stale key can keep the feature down.
      await withTimeout(
        redis.set(BREAKER_KEY, JSON.stringify(mirror), 'PX', this.cooldownMs),
        MIRROR_OP_TIMEOUT_MS,
      );
    } catch (err) {
      logger.warn('LLM breaker mirror write failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async clearMirror(): Promise<void> {
    try {
      await withTimeout(redis.del(BREAKER_KEY), MIRROR_OP_TIMEOUT_MS);
    } catch (err) {
      logger.warn('LLM breaker mirror clear failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
