---
title: Care Service — Runbook
owner: care-team
service: care-service
status: stable
diataxis: how-to
last_verified: 2026-07-23
tags: [runbook, operations, on-call, how-to]
related: [service-card, integration-and-resilience, observability]
---

# Runbook — care-service

Operational doc for on-call. Task-oriented; assumes the service is deployed (or run locally per §1).

## At a glance
| | |
|---|---|
| Health check | `GET /api/health` (Postgres + Redis fatal; Identity reachability non-fatal) |
| Hot-path SLO | doctor search < 400ms; two-week slot computation < 300ms |
| DB requirement | PostgreSQL with the **`btree_gist`** extension (overlap exclusion constraint) |
| Alert channel | `#alerts-care` |
| Upstream | Identity (`../vcare-identity-api`) via `/internal/users` — service-token flow |

## 1. Run locally
Prereqs: Node 20+, PostgreSQL 16 (**`btree_gist` available**), Redis 7, and a reachable Identity for
hydration/verification (search still works degraded without it).

```bash
cp .env.example .env     # DATABASE_URL, REDIS_URL, JWT_PUBLIC_KEY,
                         # SERVICE_CLIENT_ID, SERVICE_CLIENT_SECRET, IDENTITY_BASE_URL, file-signing keys
npm install
npm run migrate          # raw-SQL migrations; creates CREATE EXTENSION btree_gist + the exclusion constraint
npm run dev              # starts on PORT
```
If `npm run migrate` fails on the exclusion constraint, the database is missing `btree_gist` —
ensure the extension is installable (`CREATE EXTENSION IF NOT EXISTS btree_gist;`) and re-run.

## 2. Health & first triage
`GET /api/health` names which dependency is down:
- **Postgres/Redis down → 503.** These are fatal; the service cannot serve.
- **Identity down → still 200** (non-fatal). Search degrades to placeholder names — this is expected,
  not an outage of Care.

## 3. Alerts → actions
| Alert | Likely cause | First action |
|---|---|---|
| `CareHealthFailing` | Postgres or Redis unreachable | check DB/Redis connectivity; `GET /api/health` shows which |
| `SearchLatencyHigh` | missing index / cold availability cache / N+1 across doctors | check the plan is index-backed; confirm availability cache is warming; look for per-doctor queries |
| `IdentityHydrationDegraded` | Identity down/slow (Case 2) | **expected to self-heal**; confirm search still returns doctors with placeholder names and booking works; page Identity on-call if prolonged |
| `SuspensionPropagationFailing` | Identity `PATCH …/status=suspended` failing (Case 3) | **safety alert** — a doctor may still hold a live session. Verify retries are firing; escalate to Identity on-call immediately; do not let it silently drop |
| `BookingConflictSpike` | contention on popular slots (`409 SlotUnavailable`) | usually benign (exclusion constraint doing its job); investigate only if paired with errors — see §5 |
| `AuditWriteFailing` | audit store write errors | clinical access fails when audit fails — treat as an incident; check `audit_logs` writability |

## 4. Common ops
- **Identity is down — is search OK?** Yes by design (Case 2 degrade). Verify `GET /doctors` returns
  results with placeholder names and `POST /consultations` still succeeds. If booking is failing,
  Identity-down is **not** the cause — check DB/Redis. See
  [integration-and-resilience.md](./architecture/integration-and-resilience.md).
- **Handle a suspended doctor's flagged consultations.** Suspension flags the doctor's future
  consultations for admin follow-up (never auto-cancels). Admins resolve them via the unrestricted
  cancel/reschedule path (`PATCH /admin/...`). Confirm the Identity suspension (Case 3) actually
  landed — sessions must be revoked.
- **Investigate a double-book report.** A true double-book is **impossible** — the `btree_gist`
  exclusion constraint `excl_consultations_no_overlap` prevents two active consultations overlapping
  for one doctor. Confirm the constraint exists (`\d consultations`); a "double booking" is almost
  always two *different* consultation types, a cancelled/rebooked pair, or a display tz confusion
  (doctor-tz vs patient-tz). Reproduce the concurrent case: both inserts cannot commit — one gets
  `23P01` → `409 SlotUnavailable`.

## 5. Escalation
care-team → platform on-call. Cross-service (Identity) issues → Identity on-call
(`../vcare-identity-api`). Suspension-propagation failures are **safety-priority** — escalate
immediately.
