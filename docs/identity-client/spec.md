---
title: Identity Client — Spec
owner: care-team
service: care-service
module: identity-client
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, identity-client, lib, cross-service, us2, us3, security]
related: [brainstorm, phase-1, cross-service-integration, security-and-privacy, observability]
---

# Identity Client — Spec

> **Contract is the source of truth.** This component is a *caller*: the shapes it consumes are frozen by
> **Identity's** contract
> [`../../../vcare-identity-api/contracts/openapi.yaml`](../../../vcare-identity-api/contracts/openapi.yaml)
> (`POST /internal/auth/token`, `GET /internal/users`, `PATCH /internal/users/{id}/status`). Care's own
> contract [`contracts/openapi.yaml`](../../contracts/openapi.yaml) fixes the **caller** endpoints that use
> it (`/admin/applications/{id}/approve|reject`, `/admin/doctors/{id}/suspend`, `/doctors` search). On any
> conflict the contracts win; divergences are called out in **§8 Open questions**. Platform-altitude
> context (the integration cases as a platform concern, landscape, data-ownership) lives in the hub
> ([`../vcare-hub`](../../../vcare-hub)); this doc is Care-scoped and links up.

## 1. Overview

`lib/identity-client` is **cross-cutting `lib/` infrastructure**, not an `app/<module>`. It is the single
seam through which Care talks to Identity's network-isolated `/internal/*` surface. Every call across the
service boundary goes through the one injectable `IdentityClient`; no other code fetches Identity directly,
constructs a service token, or knows Identity's URL.

It exists because Care stores only Identity `user_id` **references** (never a password, a token, or a row in
Identity's DB — CLAUDE.md §1, `cross-service-integration`). To turn a `user_id` into a name, or to move an
account's state, Care must call Identity, and every such call must obey the **service-token flow** and the
**three integration cases with their opposite failure policies** (CLAUDE.md §14).

**Owns:** `IdentityClient` (`@injectable`, DI token `TOKENS.IdentityClient`, registered singleton in
`lib/di/container.ts`), its `types.ts`, the Redis keyspace `identity:*`, and the module-local `AppError`
instances in `lib/identity-client/errors.ts`. Owns **no database table** (lib infra — see §2).

**Consumers**
- **US2 · admin** — `POST /admin/applications/{id}/approve` and `/reject` call `setUserStatus(userId,
  'active'|'rejected', …)` (**Case 1**); `PATCH /admin/doctors/{id}/suspend` calls
  `setUserStatus(userId, 'suspended', …)` (**Case 3**).
- **US3 · discovery** — `GET /doctors` search and detail lists call `hydrateUsers(ids, …)` to attach names
  and avatars to `user_id`-only rows (**Case 2**). US4 consultation lists reuse the same call.

Consumers inject `IdentityClient` and call its methods; they never build a token or a URL themselves and
never fetch Identity per-row.

**Key principles**
- **One resilient seam.** Timeout, retry/backoff, token caching, correlation propagation, and the
  `X-User-Id` prohibition live here once, not at each call site.
- **The policy is per-case and explicit** (CLAUDE.md §14, the skill's "same mechanism, opposite policy").
  The client encodes it — it never lets a generic retry policy decide whether a failure is fatal.
  - **Case 2 (`hydrateUsers`) — degrade, never fail.** On any error it returns a partial/empty map and
    **never throws**; the caller falls back to a placeholder name. Booking, slots, and prices survive an
    Identity outage.
  - **Case 1 (`setUserStatus` → active/rejected) — surface the failure.** On exhausted failure it throws;
    the admin approve/reject handler lets it propagate to **502** (Care contract declares `502
    UpstreamError` on those routes).
  - **Case 3 (`setUserStatus` → suspended) — must not degrade.** More aggressive bounded retry + an
    **alert-level** log; it never silently succeeds and never swallows. The suspend handler has already
    applied the local suspension (drops the doctor from search), so it catches the exhausted-retry signal,
    **enqueues a durable retry**, and still returns 200 (the Care suspend route declares no 502 — §8).
- **No static forever-key.** The service token is short-lived, obtained via client-credentials, and cached
  only until shortly before expiry (CLAUDE.md §14).
- **Never trust or send `X-User-Id`.** The target user is always a method argument bound to a server-side
  value; the client bears only the service token.

**Dependencies**
- `lib/config/env` — `env.identity.{baseUrl, serviceClientId, serviceClientSecret}` (zod-validated, no
  secret defaults; never logged). Config from env **only**.
- `lib/redis` (`redis`) — service-token + per-user hydration cache.
- `lib/logger` (`Logger`, via `TOKENS.Logger`) — structured JSON; **never logs the client secret or a
  service token** (CLAUDE.md §8/§14).
- `lib/di` (`TOKENS.IdentityClient`, `container.ts`), `lib/error/AppError`, `pkg/utils/time`
  (`addTime`, `nowSec` — never inline `Date.now() + …`).
- **HTTP client:** the Node ≥18 global **`fetch`** (undici), with `AbortController` for the timeout. **No
  new HTTP dependency** (no axios/got — CLAUDE.md §2 "no new libraries without justification").

## 2. State & Redis keyspace (no database)

This is `lib/` infra — it owns **no PostgreSQL table** and writes no migration. Its only durable state is
in Redis (shared across Care instances so a token is not re-minted per process), plus a small in-memory
copy of the current service token.

| Key | Value | TTL | Purpose / access path |
|---|---|---|---|
| `identity:service-token` | JSON `{ accessToken, expiresAtSec, scope }` | `expires_in − REFRESH_SKEW` (≈ token life minus 30 s) | Shared cache of the current service token, so all instances reuse one client-credentials exchange. Read before every `/internal/*` call; refreshed proactively near expiry and force-refreshed once on a `401`. |
| `identity:user:{id}` | JSON `IdentityUser` | `USER_TTL` = **60 s** (short — names change far less often than search runs) | Per-user hydration cache (Case 2). Read via `MGET identity:user:{id}…` for all requested ids; misses are batch-fetched and written back with `SET … EX`. |

- **In-memory token copy.** `IdentityClient` also holds the last token in a private field to avoid a Redis
  round-trip on the hot path; Redis is the cross-instance source of truth and is re-read when the in-memory
  copy is within `REFRESH_SKEW_SEC` of expiry.
- **Redis-failure tolerance** (CLAUDE.md §11). A Redis miss/error on the token cache falls through to a
  fresh exchange; a Redis miss/error on `identity:user:*` is treated as a cache miss (fetch from Identity),
  and on the hydrate path a Redis error is swallowed to a cache miss — it never fails a search.
- **No PII beyond what Identity already returns** is added to cache values; the cache is short-lived and
  keyed by numeric id only.

## 3. Public API (the seam US2/US3 depend on)

`IdentityClient` exposes exactly three public methods plus DI wiring. Signatures are load-bearing — US2/US3
build against them.

```ts
// src/lib/identity-client/identity-client.ts
@injectable()
export class IdentityClient {
  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // Case 2 — batch hydration. DEGRADE, NEVER FAIL.
  // Returns a Map keyed by user id; ids that are missing/unresolved are simply absent
  // (caller substitutes a placeholder). NEVER throws — an Identity outage yields a partial/empty map.
  hydrateUsers(ids: number[], correlationId?: string): Promise<Map<number, IdentityUser>>;

  // Case 1 (active|rejected) and Case 3 (suspended). SURFACES failure by throwing.
  //   - active|rejected: bounded retry, then throw IdentityStatusUpdateFailed(502) → caller returns 502.
  //   - suspended:       must-not-degrade — more retries + an alert-level log, then throw
  //                      IdentitySuspensionFailed so the caller enqueues a durable retry (never swallowed).
  setUserStatus(
    userId: number,
    status: IdentityUserStatus,            // 'active' | 'rejected' | 'suspended'
    opts?: { reason?: string; correlationId?: string },
  ): Promise<void>;

  // Ops helper: is the service-token exchange reachable? Used by Care's /internal health check,
  // which treats Identity reachability as NON-fatal (Care contract, health summary).
  ping(correlationId?: string): Promise<boolean>;
}
```

### 3.1 Calls it makes (frozen by Identity's contract)

| Method | Identity call | Request | Success response used |
|---|---|---|---|
| token acquisition (private) | `POST /internal/auth/token` | `{ grant_type: "client_credentials", client_id, client_secret }` | `{ access_token, token_type: "Bearer", expires_in, scope }` |
| `hydrateUsers` | `GET /internal/users?ids=1,2,3` (Bearer service token) | query `ids` = comma-joined, **≤ 100 per call** (`^[0-9]+(,[0-9]+){0,99}$`) | `UserListResponse` `{ success, data: User[] }` — mapped to `IdentityUser` |
| `setUserStatus` | `PATCH /internal/users/{id}/status` (Bearer service token) | `{ status, reason? }` (`StatusUpdateRequest`) | `UserResponse` `{ success, data: User }` (ignored on success) |

Every internal call carries `Authorization: Bearer <service-token>` and `x-correlation-id: <correlationId>`;
none ever sends `X-User-Id`.

### 3.2 Transport defaults (all calls)

- **Timeout: 2000 ms** per attempt, via `AbortController` (`TIMEOUT_MS`).
- **Bounded retry with exponential backoff + jitter** on transient failure (network error, timeout/abort,
  HTTP `5xx`). Base ≈ `100 · 2^attempt` ms + jitter. Retry budgets: **2 retries** (3 tries) for token
  exchange, hydration, and Case 1; **4 retries** (5 tries) for Case 3 (`suspended`). `4xx` other than `401`
  is **not** retried (it is a caller/permission bug, surfaced/handled per case).
- **One refresh-and-retry on `401`.** A `401` from an internal route force-refreshes the service token once,
  then retries the same request; a second `401` is fatal for that call.
- **Correlation propagation.** The caller's `req.correlationId` is threaded through and sent as
  `x-correlation-id` (CLAUDE.md §8), so a Care request is traceable into Identity's logs.
- **Batching.** `hydrateUsers` de-duplicates ids, serves cache hits from Redis, and splits the remaining
  misses into chunks of **≤ 100** — one HTTP call per chunk (never per-row: an N+1 across the network is
  forbidden, CLAUDE.md §7/§16 and the skill).

## 4. Business rules (unit-test each — mock `fetch` + Redis)

1. **Token cached and reused, refreshed proactively near expiry.** Two calls within the token's life
   trigger **one** `POST /internal/auth/token`; when the cached token is within `REFRESH_SKEW_SEC` (30 s) of
   `expiresAtSec`, the next call re-exchanges *before* it expires. Expiry math uses `pkg/utils/time`
   (`addTime`/`nowSec`), never inline `Date.now() + …`.
2. **`hydrateUsers` degrades to an empty/partial map on Identity-down — never throws.** A timeout / network
   error / `5xx` (after retries) resolves to a `Map` of whatever was cached (possibly empty); the returned
   map omits unresolved ids and **no exception escapes**. (Unit: `fetch` rejects ⇒ resolves, size ≤ cache.)
3. **`hydrateUsers` batches at ≤ 100 and never per-row.** 250 unique cache-miss ids ⇒ exactly **3**
   `GET /internal/users` calls (100, 100, 50); 1 id ⇒ 1 call; all-cache-hit ⇒ **0** calls. Duplicate ids are
   de-duplicated before batching.
4. **`hydrateUsers` serves cache and writes back.** Ids present in `identity:user:{id}` are returned without
   an HTTP call; freshly fetched users are written back with the 60 s TTL. A Redis error is treated as a
   cache miss and never fails the call.
5. **Case 1 surfaces failure.** `setUserStatus(id, 'active'|'rejected')` that fails after its retry budget
   **throws** `IdentityStatusUpdateFailed` (status 502); the admin approve/reject handler lets it propagate
   → `502 UpstreamError` (Care contract). It never returns silently.
6. **Case 3 must-not-degrade: retries then alerts, never silently succeeds.**
   `setUserStatus(id, 'suspended')` retries up to its (larger) budget; on exhaustion it logs at
   **error/alert** level (a live suspended session is a safety problem) and **throws**
   `IdentitySuspensionFailed`. It never resolves without a confirmed 2xx from Identity. (Unit: `fetch`
   always fails ⇒ N attempts made, alert logged, method rejects — assert it does *not* resolve.)
7. **`correlationId` is propagated.** Every outbound request includes `x-correlation-id` equal to the passed
   value on token exchange, hydration, and status updates.
8. **The 2 s timeout is enforced.** A request that exceeds `TIMEOUT_MS` is aborted (`AbortController`) and
   treated as a transient failure (retried within budget, then per-case policy).
9. **Never sends `X-User-Id`; always bears the service token.** Assert no request carries an `X-User-Id`
   header and every `/internal/*` request carries `Authorization: Bearer <token>`. The target user id is the
   method argument (bound server-side from the verified decision), never client input.
10. **One refresh-and-retry on 401.** A `401` on an internal call force-refreshes the token once and retries;
    a persistent `401` surfaces per the call's policy (hydrate degrades; status update throws).
11. **Secrets and tokens are never logged.** Assert no log line (warn/error/alert) contains
    `serviceClientSecret` or a service token value (CLAUDE.md §8/§14).

## 5. Error codes

Stable `AppError` instances in `src/lib/identity-client/errors.ts` (name = wire `code` in the platform
envelope, CLAUDE.md §15). `hydrateUsers` never surfaces an error to its caller (Case 2 degrades), so its
failures are logged, not thrown. The status-update errors are thrown and shape the caller's HTTP response.

| ErrorName | HTTP | When |
|---|---|---|
| `IdentityStatusUpdateFailed` | 502 | Case 1 (`active`/`rejected`) status update failed after retries (network/timeout/5xx, or a persistent non-recoverable response). Propagated by approve/reject → `502 UpstreamError`. |
| `IdentitySuspensionFailed` | 502 | Case 3 (`suspended`) status update failed after its larger retry budget. **Alerted** before it is thrown. The suspend handler catches it, has already applied the local suspension, enqueues a durable retry, and returns 200 (see §8). |
| `IdentityTokenExchangeFailed` | 502 | `POST /internal/auth/token` returned a non-2xx (e.g. bad client credentials → 401) or malformed body. On the hydrate path this is caught and degraded; on the status path it becomes the thrown status error above. |
| `IdentityUnreachable` | 503 | Token exchange or a status update could not reach Identity at all (network/timeout) after retries. Surfaced only on the `setUserStatus` path; the hydrate path degrades instead. |

> These are the client's own errors. Identity's own `/internal/*` error envelope (`ServiceUnauthorized`,
> `ServiceForbidden`, `ValidationError`, `NotFound`) is received over the wire and mapped to the above by
> policy — Care does not re-expose Identity's internal codes to end users.

## 6. Security (CLAUDE.md §14, `cross-service-integration`)

- **Service-token flow only.** The client authenticates to `/internal/*` with a **short-lived, scoped**
  service token from the client-credentials exchange (`SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET`). **No
  static forever-key.** Credentials come from `env.identity.*` (zod-validated, no defaults) and are **never
  logged**; the minted token is **never logged** and lives only in the `identity:service-token` cache + an
  in-memory field.
- **Bearer on every internal call.** No `/internal/*` request is made without the token; a `401` triggers
  exactly one forced refresh + retry, never an unauthenticated retry.
- **Never trust or forward client identity.** The client never sends `X-User-Id` or `body.userId` as an
  authorization input. Target user ids for `setUserStatus` are bound from the **server-side verified**
  admin decision (the application/doctor row Care owns), not from request input. Actor identity for the
  matching audit entry comes from the verified admin JWT (`req.user.id`), written by the caller.
- **Correlation, not identity.** The only cross-boundary header the client adds (beyond `Authorization`
  and `content-type`) is `x-correlation-id`, for tracing.
- **Least privilege / scope.** The exchanged token is scoped to what Care needs
  (`internal.users:read internal.users:write`); Identity's internal routes enforce the scope. Care requests
  no broader scope.
- **Transport confidentiality.** `IDENTITY_BASE_URL` is the internal cluster address; `/internal/*` is
  network-isolated (unreachable from the public internet) — an infrastructure guarantee this client relies
  on but does not itself enforce (hub deployment topology).
- **Rate limiting** is applied by **Identity** on the token-exchange endpoint; Care's proactive caching (one
  live token, reused across instances) keeps exchange volume minimal and avoids tripping it.

## 7. Out of scope

- **The `/internal/*` endpoints themselves** — they are owned and specified by **Identity**
  (`../../../vcare-identity-api`). This component only *calls* them.
- **The admin/search business logic** that decides *when* to call — approve/reject/suspend handlers (US2)
  and search hydration (US3) live in their own modules; this spec defines the seam and its guarantees, not
  the call sites.
- **Care's own `/internal/*` surface** (e.g. `GET /internal/doctors/{userId}/summary`) — that is a Care
  internal *endpoint* module, a separate spec; it is not part of this client.
- **The durable retry queue / alerting transport for Case 3** — this client *throws + alerts*; the durable
  background-retry job and the alert delivery channel are operations concerns (owned by the suspend module
  + `observability.md`/runbook). Flagged in §8.
- **JWT verification of user tokens** — Care validates user JWTs locally with Identity's public key in
  `lib/auth`; that is unrelated to this service-to-service client.
- **Platform-altitude content** (the integration cases as a platform concern, capacity, deployment,
  data-ownership, cross-service ADRs) → the hub. This doc links up; it does not copy platform content down.

## 8. Open questions

1. **Scaffold vs Identity contract — token endpoint (must fix in `/develop`).** The existing scaffold
   (`src/lib/identity-client/identity-client.ts`) posts to `/internal/service-tokens` with a camelCase body
   `{ clientId, clientSecret, grantType }` and tolerantly parses `token`/`expiresIn`. **Identity's contract
   is `POST /internal/auth/token` with `{ grant_type: "client_credentials", client_id, client_secret }`
   returning `{ access_token, token_type, expires_in, scope }`.** This spec follows the **contract**; the
   scaffold path/body/parse must be updated to match. Not a contract-vs-contract conflict — a scaffold drift.
2. **Scaffold token cache is in-memory only.** This spec adds the shared `identity:service-token` Redis cache
   (task requirement) so a token is not re-minted per instance. Confirm Redis is the source of truth with an
   in-memory hot copy (recommended), or accept per-instance in-memory tokens for Phase 1.
3. **Case 3 reconciliation with the Care contract (needs a human call — resolved default recorded here).**
   `/admin/doctors/{id}/suspend` declares **200/401/403/404 and no 502**, while approve/reject declare
   `502`. This spec resolves it as: the suspend handler applies the local suspension (drops from search) +
   flags future consultations, calls `setUserStatus('suspended')`; on exhausted retries the client
   **alerts + throws `IdentitySuspensionFailed`**, the handler **catches it, enqueues a durable retry, and
   returns 200**. Confirm this (must-not-degrade = keep trying + alert, do **not** fail the admin request),
   versus surfacing a 5xx (which the contract does not currently permit).
4. **Hydration cache TTL (60 s).** A guess balancing freshness (names/avatars change rarely) against load.
   Revisit with real search volume; a longer TTL cuts Identity load, a shorter one tightens name freshness.
5. **Retry budgets / backoff constants** (Case 1 = 2 retries, Case 3 = 4 retries, base 100 ms, 2 s timeout)
   are starting values; tune against the platform NFR/SLO in the hub if p95 or Identity load dictates.

## 9. As-built

_Filled in after `/develop` (2026-07-28). Manual-QA CURL smoke still pending._

**Files** (`src/lib/identity-client/`)
- `types.ts` — domain types (`IdentityUser`, `IdentityUserStatus`, `ServiceToken`,
  `SetUserStatusOptions`, `IdentityRequestOptions`) + wire mirrors of Identity's contract
  (`ServiceTokenWireResponse`, `IdentityUserWire`, `UserListWireResponse`). No inline types in the client.
- `errors.ts` — `AppError` instances: `IdentityStatusUpdateFailedError` (502),
  `IdentitySuspensionFailedError` (502), `IdentityTokenExchangeFailedError` (502),
  `IdentityUnreachableError` (503).
- `identity-client.ts` — `@injectable() IdentityClient(logger)`; three public methods + private
  token acquisition + `request()` transport.
- `tests/unit/identity-client/*.test.ts` (+ `support.ts`) — mock global `fetch` + the `lib/redis/redis`
  module only (the sole place mocks live).

**Scaffold drift fixed (§8 Q1).** Token exchange now posts to `POST /internal/auth/token` with
`{ grant_type:'client_credentials', client_id, client_secret }` and parses the OAuth-style
`{ access_token, token_type, expires_in, scope }` — replacing the old `/internal/service-tokens` +
camelCase body/tolerant parse.

**Decisions taken**
- **Token cache (§8 Q2):** Redis `identity:service-token` (TTL `expires_in − 30s`) is the cross-instance
  source of truth; a private in-memory copy is the hot path. Read order on each call: in-memory → Redis →
  fresh exchange. Refreshed proactively 30 s before expiry (`REFRESH_SKEW_SEC`), force-refreshed once on 401.
- **Retry budgets:** token/hydrate/Case 1 = **2 retries** (3 tries); Case 3 = **4 retries** (5 tries).
  Backoff `100·2^attempt ms + jitter(0–50ms)`. Transient = network / abort(timeout) / `5xx`; a deterministic
  `4xx` (incl. a token-exchange non-2xx) is not retried. `401` on an internal call triggers exactly one
  forced token refresh + retry, outside the retry budget.
- **Per-case policy is explicit in code, not a generic retry:** `hydrateUsers` catches every failure and
  returns a partial/empty `Map` (never throws); `setUserStatus` active/rejected logs `error` + throws
  `IdentityStatusUpdateFailed`; suspended logs an **`ALERT:`** `error` line + throws `IdentitySuspensionFailed`.
- **Cache internals:** hydration reads via `MGET identity:user:{id}`, batches misses at `≤100`/call, writes
  fresh users back via a pipeline `SET … EX 60`. Redis errors on either path degrade to a cache miss and are
  logged, never fatal. Ids are de-duplicated and non-positive-integers dropped before batching.
- **Security invariants asserted by tests:** every `/internal/*` request carries `Authorization: Bearer
  <service-token>` and (when supplied) `x-correlation-id`; **no request ever carries `X-User-Id`**; the target
  user id is always the method argument; no log line contains the client secret or a service token.

**Wiring:** none required — `TOKENS.IdentityClient` was already registered singleton in
`lib/di/container.ts`; env keys (`IDENTITY_BASE_URL`, `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET`) already
exist in `lib/config/env.ts`. No new dependency (native `fetch`/undici + `AbortController`).

**Open / deferred:** §8 Q3 (Case 3 handler catches + enqueues durable retry + returns 200) and the durable
retry queue / alert transport live in the US2 suspend module + `observability`, not here (§7). `npm run
typecheck` / `npm test` were intentionally not run in this pass (repo mid parallel-build); verify in the
integration pass.

---

### Appendix — component skeleton (CLAUDE.md §3/§5/§6)

Files under `src/lib/identity-client/` (`lib/` infra; register the singleton in `lib/di/container.ts`,
which already wires `TOKENS.IdentityClient`):

| File | Contents |
|---|---|
| `identity-client.ts` | `@injectable() IdentityClient` — private token acquisition (client-credentials, Redis + in-memory cache, proactive refresh, one refresh-on-401), a private `request()` transport (2 s timeout via `AbortController`, bounded retry/backoff+jitter, Bearer + `x-correlation-id`, never `X-User-Id`), and the three public methods `hydrateUsers`, `setUserStatus`, `ping`. Encodes the per-case policy explicitly. Registered singleton. |
| `types.ts` | All module types (no inline `interface`/`type` in the client — §6): `ServiceToken`, `IdentityUser`, `IdentityUserStatus`, `SetUserStatusOptions`, `HydrateResult`, internal request-option types. See below. |
| `errors.ts` | Exported `AppError` instances: `IdentityStatusUpdateFailedError = new AppError('IdentityStatusUpdateFailed', 502)`, `IdentitySuspensionFailedError = new AppError('IdentitySuspensionFailed', 502)`, `IdentityTokenExchangeFailedError = new AppError('IdentityTokenExchangeFailed', 502)`, `IdentityUnreachableError = new AppError('IdentityUnreachable', 503)`. |

Tests: `tests/unit/identity-client/*.spec.ts` (mock global `fetch` + `redis` — the only place mocks live,
CLAUDE.md §12); the three integration cases are exercised end-to-end at the US2/US3 module level (US2 mocks
only the system-external Identity HTTP; US3 asserts search survives an Identity outage).

```ts
// src/lib/identity-client/types.ts
export type IdentityUserStatus = 'active' | 'rejected' | 'suspended';

// The public shape Identity returns (subset of its User schema) that Care actually uses.
export interface IdentityUser {
  id: number;
  publicId: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  role: 'patient' | 'doctor' | 'admin';
  status: 'pending' | 'active' | 'suspended' | 'rejected';
  timezone: string;
  locale: string;
}

// Cached service token + absolute expiry (Unix seconds) and granted scope.
export interface ServiceToken {
  accessToken: string;
  expiresAtSec: number;   // computed from expires_in via pkg/utils/time
  scope: string;
}

export interface SetUserStatusOptions {
  reason?: string;
  correlationId?: string;
}

// Internal transport options; the caller does NOT set retries — the method picks the per-case budget.
export interface IdentityRequestOptions {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  correlationId?: string;
  retries: number;        // per-case budget (2 for hydrate/Case 1; 4 for Case 3)
}
```
