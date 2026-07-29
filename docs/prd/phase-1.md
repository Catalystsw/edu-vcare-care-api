---
title: "Care Service — Phase 1 PRD"
owner: care-team
service: care-service
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [prd, phase-1, planning]
related: [system-design, overview, api, data-model]
---

# Care Service — Phase 1 PRD

The medical marketplace MVP: doctors onboard and get verified, publish availability, patients discover
them and book real-time video consultations, doctors run the consultation and write audited clinical
records. Care holds only `user_id` **references** to Identity — it never stores a password, issues a
token, or reads Identity's DB. It validates user JWTs locally (Identity's public key) and calls Identity's
`/internal/*` via the service-token flow for the three integration cases.

> **Source of truth is [`contracts/openapi.yaml`](../../contracts/openapi.yaml)** (~54 operations, 11 tags).
> This PRD frames the work; specs mirror the contract; the contract wins on any conflict.
> Out of scope is CLAUDE.md §19 (payments, prescriptions, labs, the video provider, chat, ratings, the
> Phase-2 AI service). Notifications are async and never block a booking.

## Phase-1 user stories (build order — each shippable)

| US | Title | Modules | Integration case |
|---|---|---|---|
| **US1** | Catalog & Doctor Onboarding | specialties, doctors (self-service), audit (table + writer), presigned-URL infra | — |
| **US2** | Admin Verification & Suspension | admin, `lib/identity-client` + service-token flow | **Case 1** (approve/reject), **Case 3** (suspend, must-not-degrade) |
| **US3** | Scheduling & Discovery | schedules (working-hours/exceptions/consultation-types), doctors (discovery), slot computation | **Case 2** (batch hydration, degrade-never-fail) |
| **US4** | Patients & Consultations | patients, consultations (full lifecycle) | — (uses Case 2 hydration in lists) |
| **US5** | Medical Records, Help & Internal | records (+ amendments + attachments), help, internal doctor-summary | — |

Owned entities/tables (all Identity `user_id`s are references, **never FKs**): `specialties`,
`doctor_specialties`, `doctor_profiles`, `verification_documents`, `working_hours`, `schedule_exceptions`,
`consultation_types`, `patient_profiles`, `consultations`, `medical_records`, `medical_record_amendments`,
`record_attachments`, `help_articles`, `audit_logs`.

## Binding invariants (CLAUDE.md §13 — unit-test each)
- **Non-overlap is a DB invariant** — `consultations` `btree_gist` `EXCLUDE (doctor_id WITH =,
  tstzrange(starts_at,ends_at) WITH &&) WHERE status IN (booked,waiting,in_progress)` → 23P01 = 409. The
  app is never the arbiter (ADR 0002).
- **Slots are never stored** — computed per request `WorkingHours − ScheduleExceptions − booked
  Consultations`, sliced by consultation-type duration, doctor-tz → patient-tz (ADR 0001, `timezone-slot-computation`).
- **Booking** is transactional + **strict-idempotent**; inside working hours in the **doctor's** tz; no
  past; 60-day horizon; duration + price **snapshotted** at booking (ADR 0005).
- **Lifecycle** `booked→waiting→in_progress→completed`; `cancelled`/`no_show` terminal + immutable.
- **Clinical:** a record exists only for a `completed` consultation, written only by the assigned doctor,
  **append-only after 24h** (amendment, never silent overwrite — ADR 0004); patients read own, never write.
- **Access (deny-by-default):** patients only their own; doctors their schedule + records of patients they
  **consulted**; **admins never read clinical notes**; cross-owner sensitive access returns **404 not 403**;
  every clinical access is **audited** (audit failure fails the access).
- **Files** via presigned PUT + recorded key; downloads are signed expiring URLs, never raw, never logged (ADR 0006).

## Phase-1 product decisions (resolved for this course build)
1. **Identity model** — `admin` is a JWT `role` claim (Identity emits `role ∈ {patient,doctor,admin}`);
   "doctor" capability = **owning a verified `doctor_profile`** (resolved server-side); "patient" = default
   authenticated user. Never trust client-supplied identity/`X-User-Id`.
2. **Search eligibility** = `verification_status='verified' AND is_accepting_patients AND deleted_at IS NULL`.
   Care's `verification_status` is the single source of search eligibility; kept in sync with Identity account
   state via Case 1 (approve⇒`verified`) and Case 3 (suspend⇒`suspended`).
3. **Patient profile** is lazily upserted on first `PATCH /patients/me` (or first booking); `timezone` is
   required at booking if not yet set (seed from a JWT tz claim when present).
4. **Time windows** (env-configurable): session window opens **10 min before** `starts_at` through
   `ends_at` (gates `join`/meeting-link); `no_show` grace = **15 min after** `starts_at`; cancel/reschedule
   policy window = **2h** before start (admins unrestricted).
5. **Discovery filters** — specialty / language / price / sort ship in Phase 1; `availableFrom` is
   best-effort/secondary (never blocks the < 400 ms search budget).
6. **`sortBy` allow-list** — each list endpoint enforces a per-resource whitelist of indexed sortable
   columns (reject others 400) — index-backed + injection-safe.
7. **Amendments** — `GET /records/{id}/amendments` returns an **array** (newest first); the contract gains a
   `MedicalRecordAmendmentListResponse` schema (contract updated with the build).
8. **External addressing by `public_id` (UUID)** uniformly for externally-addressable resources; numeric
   ids reserved for internal/audit (`entityId`, Identity `userId`).

## The three integration cases (CLAUDE.md §14 — opposite failure policies)
- **Case 1 (verification unlock)** — `PATCH /internal/users/:id/status` → active/rejected on admin
  approve/reject. Synchronous, required; surface **502** on upstream failure.
- **Case 2 (batch hydration)** — `GET /internal/users?ids=` (≤100/call, paged, Redis-cached) for names in
  search/lists. **Degrade, never fail** — Identity down ⇒ placeholder name, prices/slots intact, **booking
  never breaks**.
- **Case 3 (suspension)** — `PATCH …/status` → suspended (revokes sessions). **Must NOT degrade** — retry +
  alert. Care sets `verification_status=suspended` (drops from search immediately); future consultations are
  **flagged for admin follow-up**, not auto-cancelled.

Service-token flow: obtain a short-lived scoped token from Identity's `POST /internal/auth/token` (client
credentials, cached to near-expiry), 2 s timeout + retry/backoff, propagate `correlationId`.

## Delivery
One `feat/care-phase-1` branch; **GitHub issues** = one epic per US + one per module; **logical commits**
per module/US; a PR that `Closes` the issues; CI green (unit + integration with the pg/redis services).
Docs reconciled across repos (service-card → hub re-sync; INDEX/system-design).
