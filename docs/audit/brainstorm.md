---
title: Audit — Brainstorm (pointer)
owner: care-team
service: care-service
module: audit
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, audit, brainstorm, us1]
related: [spec, security-and-privacy, observability, data-model]
---

# Audit — Brainstorm (pointer)

Cross-cutting infrastructure landed in **US1** because later stories depend on it: admin actions
(US2 — approve/reject/suspend) and clinical-record access (US5 — read/create/amend/attachment) both
call the audit writer, and admins query the trail via `GET /audit-logs`.

Intent is fully captured upstream — this pointer intentionally carries no separate design:
- **PRD** — [`docs/prd/phase-1.md`](../prd/phase-1.md): US1 row (`audit` = table + writer), decision #6
  (`sortBy` allow-list), decision #8 (numeric ids reserved for internal/audit).
- **Contract (source of truth)** — [`contracts/openapi.yaml`](../../contracts/openapi.yaml), tag `audit`:
  `GET /audit-logs`; `AuditLog` schema (ids/context only, **no clinical content / PII**).
- **Architecture** — [`security-and-privacy.md`](../architecture/security-and-privacy.md) §5
  (every clinical access audited; metadata ids/context only), [`observability.md`](../architecture/observability.md)
  §4 (audit-write failures are request errors and are alerted), [`data-model.md`](../architecture/data-model.md)
  (`audit_logs`).
- **CLAUDE.md** — §13 (every clinical access audited; **audit failure fails the access**), §15, §16, §18.

Open questions: see the spec's Open Questions section (one contract-vs-decision-#6 divergence flagged).
The design is settled; proceed to `spec.md`.
