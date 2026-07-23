---
title: "ADR 0003: Opposite failure policies for Identity calls (degrade vs must-not-degrade)"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, integration, resilience, identity]
related: [integration-and-resilience, discovery-search, consultations-lifecycle]
---

# ADR 0003 — Opposite failure policies for Identity calls (degrade vs must-not-degrade)

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
Care depends on Identity over HTTP for three distinct interactions:
1. **Profile hydration** — attach doctor names to search/list results (`GET /internal/users?ids=`).
2. **Verification unlock** — flip an account to active/rejected when an admin decides
   (`PATCH /internal/users/:id/status`).
3. **Suspension** — flip an account to `suspended`, which **revokes the doctor's sessions**
   (`PATCH /internal/users/:id/status`).

A single blanket policy ("fail if Identity fails" or "always degrade") is wrong for at least one of
these. Blocking search when a *name* can't be fetched would take down commerce over cosmetics.
Silently continuing when a *suspension* can't be applied would leave a suspended doctor holding a
live session — a safety failure.

## Decision
Give each call the failure policy its **blast radius** demands:

| Case | Policy | Rationale |
|---|---|---|
| **2 — hydration** (read) | **Degrade, never fail.** Batched + cached; on failure return doctors/slots/prices with a **placeholder name**. **Booking must never break.** | A missing name is cosmetic. |
| **1 — verification** (write) | **Synchronous, required.** Care records the decision, then Identity flips the account; surface failure to the admin. | A one-off admin action; correctness over availability. |
| **3 — suspension** (write) | **Must NOT degrade.** Retry with backoff until success + **alert** on persistent failure. Never swallow. | An un-revoked suspension is a safety hazard. |

All three share the mechanics: scoped service token, **2s timeout + retry/backoff**, `correlationId`
propagation. Detail: [integration-and-resilience.md](../architecture/integration-and-resilience.md).

## Consequences
- ➕ **Availability where it's safe, durability where it matters.** Search survives an Identity
  outage; suspension never gets lost.
- ➕ Booking has **no hard dependency** on Identity being up (only on a verified JWT, validated
  locally against the public key).
- ➖ Two code paths with opposite error handling — engineers must not "simplify" them into one; the
  divergence is intentional and load-bearing.
- ➖ Case 3 needs durable retry + alerting infrastructure (a queue/outbox or a persisted retry with
  paging), heavier than a fire-and-forget call.
- ⚠️ Placeholder names (Case 2) must be visibly non-authoritative so no downstream treats a
  placeholder as a real identity.

## Alternatives considered
- **Fail-closed everywhere** — an Identity blip takes down search and booking. Rejected (availability
  cost far exceeds the benefit for a cosmetic field).
- **Degrade everywhere** — suspensions and verification could silently no-op. Rejected (safety and
  correctness).
