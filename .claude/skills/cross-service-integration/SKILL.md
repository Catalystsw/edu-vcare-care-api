---
name: cross-service-integration
description: Use when building or calling an internal (`/internal/*`) endpoint, obtaining or validating a service-to-service token, or making any cross-service call between the Identity and Care services. Covers the service-token (client-credentials) flow, the three integration cases and their OPPOSITE failure policies (degrade vs must-not-degrade), batching, caching, timeouts/retries, and the never-trust-X-User-Id rule.
---

# Cross-service integration

> ## 🚦 DOC PLACEMENT — SERVICE docs are SCOPED · HUB docs are GENERAL (binding · hub ADR 0004)
> Cross-service work is exactly where docs get misfiled. **GENERAL / platform** content — the integration cases + their failure policies, a shared endpoint's contract, platform capacity/deployment/NFR-SLO, landscape, data-ownership, cross-service ADRs — is **HUB** content (`../vcare-hub/architecture/`), **never** a single service's `docs/`. A service keeps only its **SCOPED** side (its `/internal/*` endpoint behavior, its token use) and links UP. Test: *would another service need this doc?* YES = hub, NO = service. Rule: [hub ADR 0004](../../../../vcare-hub/adr/0004-doc-altitude-split.md).

Two independently deployable services, **each with its own database**, talk over HTTP. This skill is the binding playbook for every call that crosses the boundary. The contracts themselves live in the hub (`../vcare-hub/contracts/`, `architecture/landscape.md`).

## Non-negotiable trust model
- **No shared database.** Care holds only `user_id` references; it never reads Identity's tables. Identity never stores clinical data.
- **Two token types.** A **user token** (JWT: `user_id`, `role`, `status`) authenticates end-users. A **service token** authenticates a service. **Internal routes accept only service tokens and must reject user tokens**, and are network-isolated (unreachable from the public internet).
- **Never trust a caller-supplied identity header.** `X-User-Id` (or `body.userId`) is never an authorization input. The acting user comes from the verified JWT; the acting service comes from the verified service token.
- **No static forever-key.** Service tokens are short-lived and obtained per the flow below.

## Service-token (client-credentials) flow
The caller (e.g. Care) holds `SERVICE_CLIENT_ID` / `SERVICE_CLIENT_SECRET` (from `lib/config/env.ts`, zod-validated, never logged). It exchanges them at Identity for a **short-lived, scoped** service token and sends it as `Authorization: Bearer <service-token>` on internal calls.

- Cache the token in memory until shortly before expiry (refresh proactively; use `pkg/utils/time.ts` for the expiry math — never inline `Date.now() + …`).
- Scope the token to what the call needs; the internal route checks the scope.
- On `401` from an internal route, refresh the token once and retry.

## Calling an internal endpoint (defaults)
- **Timeout: 2s.** **Retry with backoff** on transient failure (network / 5xx), bounded.
- **Always batch.** One-call-per-row across a network is an N+1 that will take the callee down at scale — collect ids and make one request (`GET /internal/users?ids=1,2,3`).
- The failure policy depends on the case — this is the core lesson. Cases 2 and 3 use the **same mechanism with opposite policies.**

## The three integration cases

### Case 1 — Verification unlocks the account (Care → Identity · synchronous · required)
A doctor uploads license + ID (owned by **Care** — medical data). The **account state** lives in Identity. On admin approval in Care:
1. Care records the verification decision on the doctor profile.
2. Care calls `PATCH /internal/users/:id/status` → `active`.
3. Identity updates the account; the doctor's next token carries active privileges.

Neither service can do this alone (Care owns the medical judgment; Identity owns the gating account state). Rejection is the same path with `rejected`. This is required and synchronous.

### Case 2 — Batch profile hydration on every listing (Care → Identity · batched · cached · **DEGRADE**)
Search returns 50 doctors; Care stores only `user_id`, so it fetches names/photos/contact in **one** call: `GET /internal/users?ids=…`.
- **Batch** (never per-row). **Cache** with a short TTL (names change far less often than search runs).
- **Degrade, never fail:** if Identity is unreachable, search still returns doctors, slots, and prices — only the display name falls back to a placeholder. **Booking must never break because Identity is slow.**

### Case 3 — Suspension revokes sessions immediately (Care → Identity · security-critical · **MUST NOT DEGRADE**)
Admin suspends a doctor:
1. Care stops all future bookings and flags upcoming consultations for admin follow-up.
2. Care calls `PATCH /internal/users/:id/status` → `suspended`; Identity **revokes all refresh tokens** so live sessions die.

**This must not degrade.** If Identity is unreachable, the suspension **fails and is retried until it succeeds, with an alert** — a suspended doctor holding a live session is a real safety problem.

## Same mechanism, opposite policy
| | Case 2 (hydration) | Case 3 (suspension) |
|---|---|---|
| Mechanism | internal call to Identity | internal call to Identity |
| If Identity is down | **degrade** to cached / placeholder name | **do not degrade** — retry until success + alert |
| Why | display convenience; booking must survive | security/safety; a live suspended session is dangerous |

Encode the policy explicitly at the call site — don't let a generic HTTP client decide.

## Internal API surface
**Identity exposes** (service-token only, network-isolated):
```
GET   /internal/users?ids=1,2,3     → batch profile lookup
PATCH /internal/users/:id/status    → active | suspended | rejected  (suspended revokes sessions)
```
**Care exposes** (service-token only):
```
GET   /internal/doctors/:userId/summary → verification state + specialty, for admin tooling
```

## Anti-patterns (stated explicitly)
- ❌ Shared database or cross-service DB reads. ❌ A static/forever service key. ❌ Trusting `X-User-Id` / `body.userId` for authz. ❌ Per-row hydration (N+1 across the network). ❌ A generic retry policy that treats Case 3 like Case 2 (or vice-versa). ❌ Logging the client secret or a service token.
