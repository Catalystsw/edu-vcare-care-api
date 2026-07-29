---
title: Care Service — Service Card
owner: care-team
service: care-service
status: stable
last_verified: 2026-07-29
tags: [service-card, catalog]
related: [index, runbook, system-design]
sync_to_hub: catalog/care-service.card.md
---

# Service Card — care-service

> This is the **cross-cutting summary** that the hub's CI syncs into
> `../vcare-hub/catalog/care-service.card.md`. Keep it short and current; it is what other teams
> (and agents) read to understand this service without cloning it.

| Field | Value |
|---|---|
| **Name** | care-service |
| **Repo** | `vcare-care-api` |
| **Owner** | care-team |
| **Status** | active |
| **Tier** | 1 (sync, critical path — search/booking hot paths) |
| **Runtime** | Node.js + TypeScript, Express v5; deployed on AWS ECS Fargate behind an ALB (autoscaled on request/concurrency) |
| **Datastore** | PostgreSQL Multi-AZ (own schema, `btree_gist` overlap exclusion) + read replica, Redis (idempotency, cached availability, profile hydration), object storage (S3) for files |
| **Scale target** | ~3,000 doctors · ~3,000 bookings/day · ~300 peak concurrent consultations — read/query-bound (see [architecture/capacity.md](./architecture/capacity.md)) |

## Responsibilities
Owns the **medical marketplace**: doctor profiles + credentials, specialties, schedules,
consultations (doctor-supplied meeting links — no video-provider integration), medical records, and
help content. Computes availability per
request (**slots are never stored**) and guarantees a doctor can never be double-booked. Holds only
`user_id` **references** to Identity — never a password, never a token, never an Identity DB read.

**Status:** Phase-1 complete — all 11 domain modules built, review-clean, unit-tested (integration +
manual-QA pending live infra): specialties, doctors (onboarding/self-service), doctors-discovery,
admin, schedules, patients, consultations, records, help, audit, internal (+ `lib/identity-client`).

## Data owned
Profiles & credentials: `doctor_profiles`, `verification_documents`, `patient_profiles`.
Catalog & schedule: `specialties`, `doctor_specialties`, `working_hours`, `schedule_exceptions`,
`consultation_types`. Consultations & clinical: `consultations`, `medical_records`,
`medical_record_amendments`, `record_attachments`. Content & audit: `help_articles`, `audit_logs`. See
[architecture/data-model.md](./architecture/data-model.md).

## Endpoints (live)
Full contract in [`contracts/openapi.yaml`](../contracts/openapi.yaml) (the source of truth). All under
`/api` except `/internal/*` (network-isolated, service-token only) and `/api/health`.

| Area | Endpoints |
|---|---|
| **Specialties** | `GET /specialties` (public) · `POST /specialties` · `PATCH /specialties/{id}` (admin) |
| **Doctors — onboarding/self** | `POST /doctors/apply` · `GET /doctors/me` · `PATCH /doctors/me` · `POST /doctors/me/documents/upload-url` · `POST /doctors/me/documents` · `GET /doctors/me/application` |
| **Doctors — discovery (public)** | `GET /doctors` (search) · `GET /doctors/{id}` (detail) · `GET /doctors/{id}/slots` |
| **Schedules (doctor self)** | `GET`/`PUT /doctors/me/working-hours` · `GET`/`POST /doctors/me/exceptions` · `DELETE /doctors/me/exceptions/{id}` · `GET`/`POST /doctors/me/consultation-types` · `PATCH /doctors/me/consultation-types/{id}` |
| **Admin** | `GET /admin/applications` · `GET /admin/applications/{id}` · `PATCH /admin/applications/{id}/approve` · `PATCH /admin/applications/{id}/reject` · `PATCH /admin/doctors/{id}/suspend` |
| **Patients** | `GET /patients/me` · `PATCH /patients/me` · `GET /patients/{id}` · `GET /patients/{id}/records` |
| **Consultations** | `POST /consultations` (patient book) · `GET /consultations` · `GET /consultations/waiting-room` · `GET /consultations/calendar` · `GET /consultations/{id}` · `PATCH /consultations/{id}/{reschedule\|cancel\|meeting-link\|join\|start\|complete\|no-show}` |
| **Records** | `POST /consultations/{id}/record` · `GET /records/{id}` · `PATCH /records/{id}` · `GET /records/{id}/amendments` · `POST /records/{id}/attachments/upload-url` · `POST /records/{id}/attachments` · `DELETE /records/{id}/attachments/{aid}` |
| **Help** | `GET /help-articles` · `GET /help-articles/{id}` (public) · `POST /help-articles` · `PATCH /help-articles/{id}` · `DELETE /help-articles/{id}` (admin) |
| **Audit** | `GET /audit-logs` (admin) |
| **Internal (S2S)** | `GET /internal/doctors/{userId}/summary` (service-token only) |
| **Health** | `GET /api/health` (DB + Redis) |

## Depends on
| Kind | Source | For | Failure policy |
|---|---|---|---|
| API (read) | Identity `GET /internal/users?ids=` | batch profile hydration for search/lists | **degrade, never fail** — placeholder name; booking must never break |
| API (write) | Identity `PATCH /internal/users/:id/status` → active/rejected | verification unlock (Case 1) | synchronous, required |
| API (write) | Identity `PATCH /internal/users/:id/status` → suspended | suspension revokes sessions (Case 3) | **must NOT degrade** — retry until success + alert |

All Identity calls use a short-lived scoped **service token**, 2s timeout + retry/backoff, and
propagate `correlationId`. JWTs are validated locally against Identity's shared **public key**.

## Emits
| Event | When |
|---|---|
| _(none — MVP)_ | Async notifications and events are a future iteration; see [architecture/future.md](./architecture/future.md). |

## Contracts
- HTTP: [`contracts/openapi.yaml`](../contracts/openapi.yaml) (public + `/internal/*`)

## Key links
- Docs index: [docs/INDEX.md](./INDEX.md)
- System design: [docs/system-design.md](./system-design.md)
- Runbook: [docs/runbook.md](./runbook.md)
