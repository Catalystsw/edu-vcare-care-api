# CLAUDE.md — Care Service (vcare)

Production-grade guidelines for the **Care Service** of the Virtual Care Platform.
A standalone **microservice** (its own repo, its own database). These rules are **binding** and override
default behavior. When in doubt, follow them strictly. Backend only — no frontend in this repo.

> Sibling services: **Identity** (`../vcare-identity-api`) and the docs **hub** (`../vcare-hub`). This repo
> knows only about itself; for cross-service questions start at the hub's `INDEX.md` (see §23).

---

## 1. Mission

Care owns **the medical marketplace**: doctor profiles and credentials, specialties, schedules,
consultations, video sessions, medical records, and help content. It holds only `user_id` **references**
to Identity — it **never stores a password, never issues a token, never reads Identity's database**.

**Owns:** `DoctorProfile`, `VerificationDocument`, `Specialty`, `DoctorSpecialty`, `WorkingHours`,
`ScheduleException`, `ConsultationType`, `Consultation`, `PatientProfile`, `MedicalRecord`,
`RecordAttachment`, `HelpArticle`, `AuditLog`.

**Validates** user JWTs locally with Identity's shared **public key** (no network call per request).
**Consumes** Identity's `/internal/users` via the service-token flow (§14). **Exposes**
`GET /internal/doctors/:userId/summary` for admin tooling.

**Out of scope (MVP):** authentication/account state (Identity) · payments/insurance · prescriptions/labs ·
the video provider itself · SMS/WhatsApp · the Phase-2 AI service. See §18.

---

## 2. Tech stack (locked — do not deviate)

| Concern | Library / Tool |
|---|---|
| Runtime | Node.js + TypeScript (**strict** mode) |
| HTTP | `express` v5+ |
| Validation | `class-validator` + `class-transformer` (DTOs); `zod` (env only) |
| DI | `tsyringe` (symbols) |
| DB | `knex` over `pg` — **query builder + raw SQL only**; **`btree_gist`** for overlap exclusion |
| Cache | `ioredis` (idempotency, cached availability windows, profile hydration cache) |
| Auth | `jsonwebtoken` — **validate** user JWTs with the shared public key; **obtain** service tokens from Identity |
| Timezones | tz-aware helpers in `pkg/utils/time.ts` (DST-safe); **never raw offset math** |
| Logging | custom structured-JSON `Logger` — **no clinical data / PII in logs** |
| Pagination | custom **cursor**-based |
| Idempotency | Redis-backed middleware (critical for booking) |
| Testing | Jest + supertest |
| IDs | `uuid` v4 public-facing; `bigserial` PK |

**ORMs are forbidden.** No new libraries without justification.

---

## 3. Folder structure & strict layering

```
src/
  app.ts server.ts routes.ts
  app/<module>/            # doctors, specialties, schedules, consultations, records, patients, help, audit
    controller/ service/ repository/ entity/ dto/ enums.ts errors.ts types.ts routes.ts
  lib/
    auth/ cache/ config/ correlation/ di/ error/ http/ idempotency/ knex/ logger/ redis/ types/ validation/
    identity-client/       # service-token flow + calls to Identity's /internal/users (§14)
  pkg/                     # framework-free utilities (time.ts — tz-aware, slug.ts, string.ts)
  migrations/              # raw-SQL knex migrations
  tests/                   # unit/ + integration/
```

```
app/  ── may import lib, pkg      lib/  ── may import pkg, env; NOT app/<module>/*      pkg/  ── pure, no lib/app/env
```
Cross-module calls go through **services**, never another module's repository.

---

## 4. Naming
Same as the platform baseline. **DB:** tables plural `snake_case`; PK `id BIGSERIAL`, FK `BIGINT` + `fk_…` + covering `idx_…`; enum-likes `VARCHAR CHECK` matching `enums.ts`; **money `INT` minor units** (`consultation_fee`, `price`) + `currency VARCHAR(3)`, never `DECIMAL`; **timestamps `TIMESTAMPTZ` UTC**; **soft-delete** `deleted_at TIMESTAMPTZ` on profiles + records; overlap via **exclusion constraint**. Routes: plural nouns, `PATCH` for partial updates. See the **`write-migration`** skill.

---

## 5. Module skeleton (every `app/<module>/`)
1. **entity** — plain class, `Partial` ctor, no decorators/DB. 2. **request DTO** — `class-validator`, via `validateBody`. 3. **response DTO** — static `from(entity)`; **controllers return DTOs, never entities**. 4. **repository** — exported **functions**, optional `conn: Knex = db`, `<MODULE>_COLUMNS` + `toEntity`, **never `SELECT *`**. 5. **service** — `@injectable()`, owns transactions, throws `AppError`, registered in `container.ts`. 6. **controller** — `@injectable()`, arrow methods, validate→service→DTO→`sendSuccess`, `catch→next`. 7. **routes** — wire `authenticate`/guards/`idempotency`. 8. **enums** — string, match CHECK. 9. **errors** — `AppError` instances. 10. **types**.

## 6. Inline types — forbidden
No `interface`/non-trivial `type` inside service/controller/repo/client/handler/middleware files → `types.ts`.

---

## 7. Database rules
- **Raw SQL** migrations only, append-only, each index commented with its query path.
- **`TIMESTAMPTZ` everywhere (UTC).** **Slots are NEVER stored** — availability is computed per request (§13, `timezone-slot-computation` skill).
- **Non-overlap is a DB invariant:** a doctor's consultations use a **`btree_gist` exclusion constraint** (`EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at) WITH &&)` filtered to active states). An app-only check races under concurrency.
- **Soft-delete** profiles + records (`deleted_at`); partial unique indexes `WHERE deleted_at IS NULL`.
- Every FK named + covered by an index; no defaults on critical columns; composite index order = equality then range (`(doctor_id, starts_at)`).
- **No N+1** — batch schedule/booking/profile reads with `whereIn`; never one query per doctor on a search page.

Full playbook: the **`write-migration`** skill (includes the exclusion-constraint recipe).

---

## 8. Cross-cutting infra
- **Env** — `zod` in `lib/config/env.ts`; no defaults on secrets (`JWT_PUBLIC_KEY`, `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET`, `IDENTITY_BASE_URL`, `DATABASE_URL`, `REDIS_URL`, file-signing keys). Never add an env var without the schema.
- **DI** — `tsyringe`, `Symbol.for()` tokens.
- **Logging** — structured JSON, `correlationId`, stack on error. **Never log clinical data, diagnoses, notes, or PII** — clinical access goes to `AuditLog`, not the log stream.
- **Errors** — `AppError` from services; never plain `Error`; never silent catch. Shared **error envelope** (§15).
- **Validation** — every body through `validateBody`.
- **Transactions** — service-owned `trx`, repos take `conn`; booking/reschedule/cancel are all-or-nothing.
- **Correlation** — `req.correlationId` echoed and **propagated on outbound calls to Identity** for cross-service tracing.
- **Health** — `/api/health` checks DB + Redis (+ optionally Identity reachability, non-fatal); 200/503.
- **Time** — tz-aware `pkg/utils/time.ts` only; never inline offset/ms math (DST-unsafe).

## 9. Pagination — cursor-based, all lists (see baseline shape). ## 10. Idempotency — Redis middleware on all writes; **`strict:true` on booking/reschedule/cancel** (client `Idempotency-Key`). ## 11. Redis — idempotency, **cached availability windows** (short TTL, invalidate on booking/schedule change), profile-hydration cache; degrade gracefully on Redis failure.

---

## 12. Testing (binding)
- **Unit** (`tests/unit`): mock collaborators (repos, services, DB, Redis, the Identity client). Only place mocks live. Infra-failure + Identity-down/degrade scenarios are unit tests. <100ms.
- **Integration** (`tests/integration`): real HTTP via supertest against **real** services, repos, DB, Redis. **Never mock repos/services/DB/Redis.** Mock only system-external calls (Identity's HTTP API, the email/video provider). Seed/clean via real DB; truncate per suite. No infra mocks in `tests/setup.ts`.
- **Unit-test every §13 business rule.** **e2e-test flows A, B, C, D, G** (onboarding, discovery→booking, consultation, reschedule, suspension).

---

## 13. Care business rules (unit-test each)
**Scheduling** 1. A doctor can **never** have two overlapping consultations (DB exclusion constraint). 2. Bookings fall inside the doctor's working hours for that date, evaluated in the **doctor's** tz. 3. No booking in the past; horizon **60 days**. 4. Duration comes from the **ConsultationType**, not a global. 5. Booking is **transactional and idempotent** — concurrent attempts on one slot must not both succeed; a duplicate submission must not double-book.
**Eligibility** 6. Only `verified` + `active` + `accepting` doctors appear in search or accept bookings. 7. A suspended doctor's future consultations are flagged for admin follow-up; no new bookings. 8. Patients need a verified email before booking (from the JWT `status`).
**Lifecycle** `booked → waiting → in_progress → completed`, with `cancelled`/`no_show` terminal. 9. Terminal states are immutable. 10. Patients cancel/reschedule only **outside the policy window** (default 2h before start); admins have no such restriction. 11. `no_show` only after start + grace. 12. The video room opens only within the session window.
**Clinical** 13. A `MedicalRecord` exists only for a `completed` consultation. 14. Only the **assigned** doctor writes it. 15. Records are **append-only after 24h** — a correction is an **amendment**, never a silent overwrite. 16. Patients read their own records; never write clinical fields.
**Access** 17. Patients access only their own consultations/records/profile. 18. Doctors access their own schedule + records of patients they have **consulted**. 19. Admins manage verification/suspension/bookings/help — **never clinical notes**.
**Data** 20. Timestamps UTC; every user has a tz and sees their own. 21. All lists paginated + filterable. 22. Soft-delete only; hard delete never exposed.

**Slots are never stored** — computed `WorkingHours − ScheduleExceptions − booked Consultations`, sliced by consultation-type duration, doctor-tz → patient-tz. See the **`timezone-slot-computation`** skill.

---

## 14. Cross-service & resilience (stricter)
Care talks to Identity over HTTP with a **service token** (client-credentials from `SERVICE_CLIENT_ID`/`SECRET`, short-lived, scoped, cached). **Never trust `X-User-Id`**; the acting user comes from the verified JWT. **2s timeout + retry/backoff** on internal calls. The three cases and their **opposite failure policies** are binding — see the **`cross-service-integration`** skill:
- **Case 1 — verification unlock** (`PATCH /internal/users/:id/status` → active/rejected): synchronous, required. Care records the medical decision, Identity flips the account.
- **Case 2 — batch profile hydration** (`GET /internal/users?ids=`): batched + cached; **degrade, never fail** — if Identity is down, search still returns doctors/slots/prices with a placeholder name. **Booking must never break.**
- **Case 3 — suspension** (`PATCH …/status` → suspended, revokes sessions): **must NOT degrade** — retry until success + alert. A suspended doctor holding a live session is a safety problem.

## 15. Security (stricter than baseline)
RBAC + ownership on **every** endpoint, deny-by-default; role from the verified JWT, ownership resolved server-side. Doctors reach only patients they consulted (verified by query); **admins never read clinical notes**; return `404` (not `403`) for cross-owner access to a sensitive resource. **Every clinical-record access is audited** to `AuditLog`. **Signed, expiring URLs** for verification documents and record attachments. No clinical data/PII in logs. Rate-limit public search. See the **`rbac-ownership-guard`** skill.

## 16. Error envelope (shared) — `{ success:false, error:{ code, message, correlationId } }`; success `{ success:true, data, meta? }`. Identical to Identity.

## 17. Performance (hot paths)
**Search < 400ms; two-week slot computation < 300ms.** No N+1 across doctors (batch); every query index-backed; no `SELECT *`; cache availability windows; cursor pagination; rate-limit public search; long work off the request path.

---

## 18. Implementing a new module (exact order)
1. Migration → 2. Entity → 3. Request DTO(s) → 4. Response DTO(s) → 5. Repository fns → 6. Service (register) → 7. Controller (register) → 8. `routes.ts` → 9. mount → 10. tests → 11. manual CURL. **One module end-to-end before the next.** Never mark done while typecheck/tests fail.

## 19. Out of scope (do not build)
Authentication/account state (Identity) · payments/refunds/insurance · prescriptions/e-pharmacy · lab orders/results · the video infrastructure (a third-party room provider is assumed) · chat between consultations · ratings/reviews · SMS/WhatsApp · group practices/clinic accounts · mobile apps · waiting lists. **Phase-2 AI (complaint parsing, summaries, ICD-10, help RAG, booking agent) is a separate future service** — every AI clinical artifact is a **draft the doctor confirms**, and red-flag symptoms escalate to a human. Notifications (email) are async and never block a booking.

---

## 20. Skills — use them
**Project skills** (`.claude/skills/`): **`write-migration`** (raw SQL, TIMESTAMPTZ, exclusion constraints, soft-delete) · **`timezone-slot-computation`** (availability, booking, tz — before any schedule/booking work) · **`cross-service-integration`** (the Identity calls + the three cases) · **`rbac-ownership-guard`** (role/ownership/clinical access).
**Installed skills** (`.claude/skills/`, skills.sh) by topic: `postgresql-best-practices`, `sql-best-practices`, `redis-best-practices`, `express-typescript`, `nodejs-development`, `typescript`, `zod-schema-validation`, `clean-architecture`, `microservices`, `performance-optimization`, `jest`, `testing`, `security-best-practices`, `jwt-security`, `rabbitmq-development` (async/future), `docker`, `ci-cd-best-practices`, `observability-guidelines`, `git-workflow`.

## 21. System design — "let's system design"
When the user says **"let's system design"** (or asks to design/architect something), **follow `.claude/commands/system-design.md`** — the interactive Socratic architect. It records decisions as `docs/system-design.md` + `architecture/*` shards + `docs/adr/NNNN-*.md`, updating the hub for cross-service topics. Don't free-hand architecture.

## 22. Documentation structure

> ### 🚦 DOC PLACEMENT IS BINDING — SERVICE docs are SCOPED · HUB docs are GENERAL (hub [ADR 0004](../vcare-hub/adr/0004-doc-altitude-split.md))
> Decide **altitude before writing any doc.** A platform doc in the service repo is a recurring, high-severity mistake.
> - **GENERAL / platform → the HUB (`../vcare-hub/architecture/`):** architecture **overview**, **capacity** model, **deployment** topology, **NFR/SLO**, landscape, data-ownership, cross-service ADRs. Anything spanning ≥2 services or describing the whole platform.
> - **SCOPED / service → this repo (`docs/`):** ONLY Care's own internals — its data-model, api, scheduling/consultations/records, security, its **service-specific** capacity/operations, module specs, service-local ADRs. **Link UP** to the hub; **never** copy a platform doc down.
> - **The one-line test:** *would another service need this doc to reason about the system?* → **YES = hub · NO = service.**

Per-module workflow is the backbone; the advanced structure extends it. **Diátaxis is a lens, not a folder tree.**
```
docs/
  INDEX.md · service-card.md (synced to ../vcare-hub) · system-design.md · architecture/ · runbook.md · quickstart.md · adr/
  <module>/  brainstorm.md · spec.md · tasks.md · manual-qa.md · reviews/
contracts/openapi.yaml   # HTTP contract — SOURCE OF TRUTH (incl. /internal/*)
```
**Doc rules:** (1) frontmatter mandatory (`title, owner, service, status, last_verified, tags, related` + `module`/`diataxis`); bump `last_verified` today. (2) contracts are the source of truth (contract wins). (3) keep `INDEX.md` current. (4) service card ↔ hub (never hand-copy). (5) decisions → ADRs (append-only). (6) one doc = one job. (7) **Doc altitude — platform vs service (binding, hub [ADR 0004](../vcare-hub/adr/0004-doc-altitude-split.md)):** a doc lives by **altitude**, not by who wrote it. **Platform-altitude** docs — architecture overview, capacity model, deployment topology, NFR/SLO, landscape, data-ownership, cross-service ADRs — live in the **hub** (`../vcare-hub/architecture/`). **Service-altitude** docs — how **Care** is built (its own overview/data-model/scheduling/consultations/records/security, its service-specific capacity + operations, service-local ADRs) — live **here**, with an **up-link** to the hub. **Never duplicate** — the service doc links up, it does not copy platform content down. When `/system-design` produces both, write the platform part in the hub and the service part here.

## 23. The workflow & the hub
Workflow: `/brainstorm → /construct-spec → /develop → /write-tests → /manual-qa → /review-code → /update-docs` (or `/develop-feature-e2e`), plus `/system-design`. Task status `[ ]→[~]→[x]`; review lifecycle create→fix→verify/delete (absence = clean); `/review-code` fans out parallel dimension reviewers for non-trivial modules. **Project management is on GitHub Issues, delivery via PR** (prefer a GitHub MCP if connected, else the `gh` CLI; repo `Catalystsw/edu-vcare-care-api`): open a tracking issue per user story/module at kickoff, build on a `feat/*` branch with issue-referencing Conventional Commits, and finish by opening a PR that `Closes #…` — see the GitHub section of `/develop-feature-e2e`.

Cross-service context lives in the **hub** (`../vcare-hub`).

**When to READ the hub** — retrieval escalates: 1. local grep → 2. hub `INDEX.md` → 3. hub content (stop) → 4. **is Identity checked out locally** (`../vcare-identity-api`)? if yes read on disk; **if unsure, ASK** → 5. GitHub MCP peek → 6. clone only to actually work there.

**When to WRITE in the hub vs here** (doc-altitude rule, §22 rule 7): write **in the hub** when the doc is **platform-altitude** — it spans/compares services or describes the whole system (platform architecture overview, capacity model, deployment topology, NFR/SLO, landscape, data-ownership, cross-service ADRs). Write **here** when it concerns **only Care's internals**, and add an up-link to the hub. If a `/system-design` pass produces both, write the platform part in the hub and the service part here. Synced artifacts (`service-card.md`, `contracts/openapi.yaml`) stay here as source of truth; the hub **re-syncs** them (`cd ../vcare-hub && scripts/sync-from-spoke.sh care-service ../vcare-care-api`), never hand-copied.
