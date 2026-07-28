import {inject, injectable} from 'tsyringe';
import {env} from '../config/env';
import {TOKENS} from '../di/tokens';
import {AppError} from '../error/AppError';
import type {Logger} from '../logger/logger';
import {redis} from '../redis/redis';
import {addTime, nowSec} from '../../pkg/utils/time';
import {
  IdentityStatusUpdateFailedError,
  IdentitySuspensionFailedError,
  IdentityTokenExchangeFailedError,
  IdentityUnreachableError,
} from './errors';
import type {
  IdentityRequestOptions,
  IdentityUser,
  IdentityUserStatus,
  IdentityUserWire,
  ServiceToken,
  ServiceTokenWireResponse,
  SetUserStatusOptions,
  UserListWireResponse,
} from './types';

// The one resilient seam between Care and Identity's network-isolated /internal/*
// surface (CLAUDE.md §14 + the cross-service-integration skill). It owns token
// acquisition (client-credentials, Redis + in-memory cache, proactive refresh,
// one refresh-on-401), the transport (2s timeout, bounded retry/backoff+jitter,
// Bearer + x-correlation-id, never X-User-Id), and the three public methods that
// encode the per-case policy explicitly:
//   - hydrateUsers  (Case 2) — DEGRADE, NEVER FAIL.
//   - setUserStatus (Case 1 active/rejected — surface; Case 3 suspended — alert+throw)
//   - ping          — non-fatal reachability probe.
@injectable()
export class IdentityClient {
  private readonly baseUrl = env.identity.baseUrl.replace(/\/+$/, '');

  // Hot in-memory copy of the current token; Redis is the cross-instance source
  // of truth and is re-read/re-minted when this copy is near expiry.
  private inMemoryToken: ServiceToken | null = null;

  // Refresh the token this many seconds before its real expiry.
  private static readonly REFRESH_SKEW_SEC = 30;
  private static readonly TIMEOUT_MS = 2000;

  // Per-case retry budgets (total tries = retries + 1).
  private static readonly HYDRATE_RETRIES = 2; // Case 2
  private static readonly STATUS_RETRIES = 2; // Case 1 (active|rejected)
  private static readonly SUSPEND_RETRIES = 4; // Case 3 (suspended) — must not degrade

  private static readonly BACKOFF_BASE_MS = 100;
  private static readonly MAX_IDS_PER_CALL = 100;
  private static readonly USER_TTL_SEC = 60;

  private static readonly SERVICE_TOKEN_KEY = 'identity:service-token';

  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // --- Public API (the seam US2/US3 depend on) ------------------------------

  // Case 2 — batch hydration. DEGRADE, NEVER FAIL. Returns a Map keyed by user
  // id; unresolved ids are simply absent (caller substitutes a placeholder). An
  // Identity outage yields a partial/empty map — no exception ever escapes.
  async hydrateUsers(ids: number[], correlationId?: string): Promise<Map<number, IdentityUser>> {
    const result = new Map<number, IdentityUser>();

    // De-duplicate + drop non-positive-integer ids.
    const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (unique.length === 0) return result;

    // 1. Serve cache hits (MGET). A Redis error is treated as an all-miss.
    const cached = await this.readUsersFromCache(unique);
    const misses: number[] = [];
    for (const id of unique) {
      const hit = cached.get(id);
      if (hit) result.set(id, hit);
      else misses.push(id);
    }
    if (misses.length === 0) return result;

    // 2. Batch the misses at <=100 per call (never per-row: an N+1 across the
    //    network is forbidden). Each chunk degrades independently.
    for (const chunk of this.chunk(misses, IdentityClient.MAX_IDS_PER_CALL)) {
      try {
        const wire = await this.request<UserListWireResponse>({
          method: 'GET',
          path: '/internal/users',
          query: {ids: chunk.join(',')},
          correlationId,
          retries: IdentityClient.HYDRATE_RETRIES,
        });
        const users = (wire?.data ?? []).map((u) => this.toIdentityUser(u));
        for (const u of users) result.set(u.id, u);
        await this.writeUsersToCache(users);
      } catch (err) {
        // Case 2 policy: degrade, never fail. Log and return what we have.
        this.logger.warn('Identity hydrateUsers degraded (partial/empty map)', {
          chunkSize: chunk.length,
          correlationId,
          error: errMessage(err),
        });
      }
    }

    return result;
  }

  // Case 1 (active|rejected) and Case 3 (suspended). SURFACES failure by throwing.
  //   - active|rejected: bounded retry, then throw IdentityStatusUpdateFailed(502).
  //   - suspended:       more retries + an alert-level log, then throw
  //                      IdentitySuspensionFailed (caller enqueues a durable retry).
  async setUserStatus(
    userId: number,
    status: IdentityUserStatus,
    opts: SetUserStatusOptions = {},
  ): Promise<void> {
    const {reason, correlationId} = opts;
    const isSuspend = status === 'suspended';
    const retries = isSuspend ? IdentityClient.SUSPEND_RETRIES : IdentityClient.STATUS_RETRIES;
    const body = reason !== undefined ? {status, reason} : {status};

    try {
      await this.request<unknown>({
        method: 'PATCH',
        path: `/internal/users/${userId}/status`,
        body,
        correlationId,
        retries,
      });
    } catch (err) {
      if (isSuspend) {
        // Case 3 — must not degrade. A live suspended session is a safety
        // problem: log at alert (error) level, then throw so the suspend handler
        // enqueues a durable retry. Never silently succeeds.
        this.logger.error('ALERT: Identity suspension failed after retries — enqueue durable retry', {
          userId,
          status,
          retries,
          correlationId,
          error: errMessage(err),
        });
        throw IdentitySuspensionFailedError;
      }
      // Case 1 — surface the failure so approve/reject returns 502.
      this.logger.error('Identity status update failed after retries', {
        userId,
        status,
        retries,
        correlationId,
        error: errMessage(err),
      });
      throw IdentityStatusUpdateFailedError;
    }
  }

  // Ops helper: is the service-token exchange reachable? Non-fatal — Care's
  // /internal health check treats Identity reachability as advisory. Uses the
  // cached token when fresh (cheap), otherwise re-exchanges (a real probe).
  async ping(correlationId?: string): Promise<boolean> {
    try {
      await this.getServiceToken();
      return true;
    } catch (err) {
      this.logger.warn('Identity ping failed', {correlationId, error: errMessage(err)});
      return false;
    }
  }

  // --- Token acquisition ----------------------------------------------------

  // Return a usable service token: in-memory hot copy → Redis shared cache →
  // fresh client-credentials exchange. `forceRefresh` bypasses both caches (used
  // once on a 401).
  private async getServiceToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh) {
      if (this.inMemoryToken && this.isFresh(this.inMemoryToken)) {
        return this.inMemoryToken.accessToken;
      }
      const cached = await this.readTokenFromRedis();
      if (cached && this.isFresh(cached)) {
        this.inMemoryToken = cached;
        return cached.accessToken;
      }
    }
    return this.exchangeToken();
  }

  // A token is fresh while it is more than REFRESH_SKEW_SEC from expiry, so we
  // re-mint proactively *before* it dies (expiry math via pkg/utils/time).
  private isFresh(token: ServiceToken): boolean {
    return token.expiresAtSec - IdentityClient.REFRESH_SKEW_SEC > nowSec();
  }

  // Exchange client credentials for a scoped service token, caching it in Redis
  // (shared across instances) and in memory. Never logs the secret or the token.
  private async exchangeToken(): Promise<string> {
    const res = await this.fetchWithTimeout(`${this.baseUrl}/internal/auth/token`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: env.identity.serviceClientId,
        client_secret: env.identity.serviceClientSecret,
      }),
    });

    if (!res.ok) {
      // Non-2xx (e.g. bad credentials → 401) is deterministic — surfaced, not retried.
      throw IdentityTokenExchangeFailedError;
    }

    const data = (await res.json()) as ServiceTokenWireResponse;
    if (!data.access_token || typeof data.expires_in !== 'number') {
      throw IdentityTokenExchangeFailedError;
    }

    const token: ServiceToken = {
      accessToken: data.access_token,
      expiresAtSec: Math.floor(addTime(data.expires_in, 's').getTime() / 1000),
      scope: data.scope ?? '',
    };

    this.inMemoryToken = token;
    await this.writeTokenToRedis(token, data.expires_in);
    return token.accessToken;
  }

  private async readTokenFromRedis(): Promise<ServiceToken | null> {
    try {
      const raw = await redis.get(IdentityClient.SERVICE_TOKEN_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as ServiceToken;
    } catch (err) {
      // Redis-failure tolerance (CLAUDE.md §11): fall through to a fresh exchange.
      this.logger.warn('Identity service-token cache read failed; re-exchanging', {
        error: errMessage(err),
      });
      return null;
    }
  }

  private async writeTokenToRedis(token: ServiceToken, expiresIn: number): Promise<void> {
    // TTL = token life minus the refresh skew, so the shared copy is dropped
    // shortly before it would be served stale.
    const ttl = Math.max(1, expiresIn - IdentityClient.REFRESH_SKEW_SEC);
    try {
      await redis.set(IdentityClient.SERVICE_TOKEN_KEY, JSON.stringify(token), 'EX', ttl);
    } catch (err) {
      this.logger.warn('Identity service-token cache write failed', {error: errMessage(err)});
    }
  }

  // --- Transport ------------------------------------------------------------

  // Authenticated internal call: 2s timeout per attempt, bounded retry/backoff on
  // transient failure (network/timeout/5xx), one forced refresh-and-retry on 401.
  // Returns the parsed JSON body; throws on exhausted failure (callers apply the
  // per-case policy). Never sends X-User-Id.
  private async request<T>(options: IdentityRequestOptions): Promise<T> {
    const {method, path, query, body, correlationId, retries} = options;
    const url = this.buildUrl(path, query);

    let attempt = 0;
    let refreshedOnce = false;

    for (;;) {
      // 1. Acquire a token (may exchange). Network failure is transient; a
      //    deterministic exchange error (AppError) is surfaced immediately.
      let token: string;
      try {
        token = await this.getServiceToken(refreshedOnce);
      } catch (err) {
        if (!(err instanceof AppError) && attempt < retries) {
          await this.backoff(attempt++, path, correlationId);
          continue;
        }
        throw err instanceof AppError ? err : IdentityUnreachableError;
      }

      // 2. Make the call (2s timeout). A thrown fetch = network/abort = transient.
      let res: Response;
      try {
        res = await this.fetchWithTimeout(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            ...(correlationId ? {'x-correlation-id': correlationId} : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (err) {
        if (attempt < retries) {
          await this.backoff(attempt++, path, correlationId);
          continue;
        }
        throw IdentityUnreachableError;
      }

      // 3. One forced refresh-and-retry on 401 (does not consume the budget).
      if (res.status === 401 && !refreshedOnce) {
        refreshedOnce = true;
        continue;
      }

      // 4. 5xx is transient — retry within budget.
      if (res.status >= 500) {
        if (attempt < retries) {
          await this.backoff(attempt++, path, correlationId);
          continue;
        }
        throw IdentityUnreachableError;
      }

      // 5. Other non-2xx (incl. a persistent 401) is a caller/permission fault —
      //    not retried, surfaced for the per-case policy to map.
      if (!res.ok) {
        throw new AppError('IdentityRequestFailed', 502, `Identity ${method} ${path} -> ${res.status}`);
      }

      return (await res.json()) as T;
    }
  }

  private buildUrl(path: string, query?: Record<string, string>): string {
    const base = `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
    if (!query || Object.keys(query).length === 0) return base;
    return `${base}?${new URLSearchParams(query).toString()}`;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IdentityClient.TIMEOUT_MS);
    try {
      return await fetch(url, {...init, signal: controller.signal});
    } finally {
      clearTimeout(timer);
    }
  }

  // Exponential backoff with jitter: ~100ms, ~200ms, ~400ms, ~800ms …
  private backoff(attempt: number, path: string, correlationId?: string): Promise<void> {
    const base = IdentityClient.BACKOFF_BASE_MS * 2 ** attempt;
    const delay = base + Math.floor(Math.random() * 50);
    this.logger.warn('Identity call transient failure — retrying', {path, attempt, delayMs: delay, correlationId});
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  // --- Hydration cache ------------------------------------------------------

  private async readUsersFromCache(ids: number[]): Promise<Map<number, IdentityUser>> {
    const map = new Map<number, IdentityUser>();
    try {
      const raws = await redis.mget(...ids.map(userKey));
      raws.forEach((raw, i) => {
        if (!raw) return;
        try {
          map.set(ids[i], JSON.parse(raw) as IdentityUser);
        } catch (err) {
          // Corrupt cache entry — treat as a miss.
          this.logger.warn('Identity user cache entry corrupt; treating as miss', {
            userId: ids[i],
            error: errMessage(err),
          });
        }
      });
    } catch (err) {
      // Redis-failure tolerance: an error is a cache miss, never a search failure.
      this.logger.warn('Identity user cache read failed; treating as miss', {error: errMessage(err)});
    }
    return map;
  }

  private async writeUsersToCache(users: IdentityUser[]): Promise<void> {
    if (users.length === 0) return;
    try {
      const pipeline = redis.pipeline();
      for (const u of users) {
        pipeline.set(userKey(u.id), JSON.stringify(u), 'EX', IdentityClient.USER_TTL_SEC);
      }
      await pipeline.exec();
    } catch (err) {
      this.logger.warn('Identity user cache write failed', {error: errMessage(err)});
    }
  }

  private toIdentityUser(u: IdentityUserWire): IdentityUser {
    return {
      id: u.id,
      publicId: u.publicId,
      email: u.email,
      fullName: u.fullName,
      avatarUrl: u.avatarUrl ?? null,
      role: u.role,
      status: u.status,
      timezone: u.timezone,
      locale: u.locale,
    };
  }

  private chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      out.push(items.slice(i, i + size));
    }
    return out;
  }
}

// Redis key for a per-user hydration cache entry (identity:user:{id}).
function userKey(id: number): string {
  return `identity:user:${id}`;
}

// Extract a safe, secret-free message for logs (never the token/credentials).
function errMessage(err: unknown): string {
  if (err instanceof AppError) return err.code;
  if (err instanceof Error) return err.message;
  return String(err);
}
