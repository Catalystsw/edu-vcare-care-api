---
title: Care Service — Architecture Overview
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, overview, explanation]
related: [system-design, data-model, integration-and-resilience]
---

# Architecture Overview

> **Service-altitude doc.** This describes **Care's** role and boundaries. For the **platform**
> architecture (system-of-systems, capacity model, deployment topology, NFR/SLO), start at the hub:
> [`../vcare-hub/architecture/overview.md`](../../../vcare-hub/architecture/overview.md). Placement rule:
> [hub ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md).

The "why" and the shape. Detail lives in the sibling shards; this doc holds the map and the
boundaries.

## 1. Shape
```
                              user JWT (validated locally vs Identity public key)
                                          │
patient / doctor / admin ──HTTP──▶ Express (Care) ──▶ controllers ──▶ services ──▶ repositories ──▶ PostgreSQL
                                          │                                │            (own schema, btree_gist)
                                          │                                ├──▶ Redis (idempotency, cached availability, hydration)
                                          │                                └──▶ identity-client ──▶ Identity /internal/users
admin tooling ──HTTP──▶ GET /internal/doctors/:userId/summary  (bearer service token; user tokens rejected)
```
Two audiences meet in one service: **public/user traffic** (cookie-auth user JWTs) and a single
**internal** endpoint for admin tooling (bearer service token, network-isolated). Business rules
live in services; repositories never leak across modules (cross-module reads go through a service).

## 2. What Care owns vs borrows
- **Owns (single writer):** doctor profiles + verification documents, specialties and their
  doctor mappings, working hours + schedule exceptions, consultation types, consultations, patient
  profiles, medical records + attachments, help articles, and the audit log. Full schema:
  [data-model.md](./data-model.md).
- **Borrows (never stores long-term):** user identity/contact — hydrated from Identity's
  `/internal/users` per request and cached briefly. Care holds only `user_id` references; it never
  stores a password, issues a token, or reads Identity's database. See
  [integration-and-resilience.md](./integration-and-resilience.md).

## 3. The two invariants that shape the service
1. **Slots are never stored.** Availability is computed per request from
   `WorkingHours − ScheduleExceptions − booked Consultations`, sliced by consultation-type duration,
   in the doctor's timezone and rendered in the patient's. Rationale:
   [ADR 0001](../adr/0001-slots-computed-not-stored.md); algorithm:
   [scheduling-and-slots.md](./scheduling-and-slots.md).
2. **A doctor can never be double-booked.** Non-overlap is a **database** invariant — a `btree_gist`
   exclusion constraint on `consultations`, not an application check that races under concurrency.
   Rationale: [ADR 0002](../adr/0002-overlap-exclusion-constraint.md).

## 4. Boundaries this service holds
- **No cross-service DB reads.** Identity is reached only over HTTP with a scoped service token.
- **Trust the JWT, never `X-User-Id`.** The acting user is always the verified token subject; role
  and ownership are resolved server-side (deny-by-default). See
  [security-and-privacy.md](./security-and-privacy.md).
- **Admins never read clinical notes.** Clinical content is visible only to the patient and the
  assigned doctor; every clinical access is audited.
- **Degrade on the read path, never on the safety path.** If Identity is down, search still returns
  doctors/slots/prices with placeholder names and booking still works; suspension propagation, by
  contrast, must never degrade. See [ADR 0003](../adr/0003-degrade-vs-must-not-degrade-cross-service.md).

## 5. Request lifecycle (cross-cutting middleware)
Correlation ID → JWT validation (local, public key) → RBAC/ownership guard → `validateBody(DTO)` →
idempotency (on writes; `strict:true` on booking/reschedule/cancel) → controller → service
(owns the transaction) → repository. Errors surface through the shared envelope
(`{ success:false, error:{ code, message, correlationId } }`); success is `{ success:true, data, meta? }`.
