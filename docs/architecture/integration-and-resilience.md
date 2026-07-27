---
title: Care Service — Integration & Resilience
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, integration, identity, resilience, explanation]
related: [discovery-search, consultations-lifecycle, adr-0003, security-and-privacy]
---

# Integration & Resilience

How Care talks to Identity, and the **opposite failure policies** that make the platform safe. Rules
trace to CLAUDE.md §14; see the `cross-service-integration` skill for the implementation playbook.

## 1. The service-token flow
Care reaches Identity **only over HTTP**, never its database. Each internal call carries a
short-lived, scoped **service token** obtained from Identity's **`POST /internal/auth/token`**
(client-credentials, `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET`) and cached until near expiry. Every
call:
- has a **2s timeout** with **retry + backoff**,
- propagates the request's `correlationId` for cross-service tracing,
- **never trusts `X-User-Id`** — the acting user is always the verified JWT subject.

User JWTs, separately, are validated **locally** against Identity's **public key**, which Care holds in
its **env config** (asymmetric signing; no JWKS endpoint) — no network round-trip per request.

## 2. The three cases (binding — opposite policies)
| Case | Call | Trigger | Failure policy |
|---|---|---|---|
| **1 — Verification unlock** | `PATCH /internal/users/:id/status` → `active` / `rejected` | admin approves/rejects an application | **synchronous, required.** Care records the medical decision, then Identity flips the account. Surface the error if it fails. |
| **2 — Batch profile hydration** | `GET /internal/users?ids=` (**max 100 ids/call** — page the batch) | search / lists need doctor names | **degrade, never fail.** Batched + cached. If Identity is down, return doctors/slots/prices with a **placeholder name**. **Booking must never break.** |
| **3 — Suspension** | `PATCH /internal/users/:id/status` → `suspended` (revokes sessions) | admin suspends a doctor | **must NOT degrade.** Retry until success + **alert**. A suspended doctor holding a live session is a safety problem. |

The tension between Case 2 and Case 3 is deliberate and is the subject of
[ADR 0003](../adr/0003-degrade-vs-must-not-degrade-cross-service.md): a missing name is cosmetic and
must never block commerce; an un-revoked suspension is a safety failure and must never be swallowed.

## 3. Suspension: the full flow
1. Admin calls `PATCH /admin/doctors/:id/suspend`.
2. Care sets the doctor ineligible (`suspended`) — the doctor **immediately disappears from search**
   and accepts no new bookings (§13.7).
3. Care calls Identity (Case 3) to flip the account to `suspended`, **revoking the doctor's
   sessions**. This step retries until it succeeds and alerts on persistent failure — it must not be
   left in a half-suspended state.
4. The doctor's **future consultations are flagged for admin follow-up** (not silently cancelled);
   admins resolve them via the unrestricted cancel/reschedule path
   ([consultations-lifecycle.md §3](./consultations-lifecycle.md)).

## 4. Resilience posture summary
- **Read path (hydration):** best-effort, cached, degrades to placeholders. Redis or Identity being
  down slows or dims the page but never blocks booking.
- **Safety path (suspension):** durable, retried, alerted. Never degrades.
- **Write path (verification):** synchronous and required; failure is surfaced, not hidden.
- **Health:** `/api/health` checks DB + Redis (fatal) and optionally Identity reachability
  (non-fatal) — see [observability.md](./observability.md).
