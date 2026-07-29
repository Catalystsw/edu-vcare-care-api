---
title: "Admin module — Tasks (verification & suspension)"
owner: care-team
service: care-service
module: admin
status: in-progress
diataxis: how-to
last_verified: 2026-07-29
tags: [module, admin, verification, suspension, us2, tasks]
related:
  - spec
  - brainstorm
  - ../doctors/spec
  - ../audit/spec
  - ../../contracts/openapi.yaml
---

# admin — Tasks

_Source: docs/admin/spec.md • Updated: 2026-07-29_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) `20260728002020_add_admin_indexes.ts` — two partial composite indexes on
  `doctor_profiles` for the admin-list keyset (`(verification_status, created_at DESC, id DESC)`
  and `(created_at DESC, id DESC)`), each commenting its query path. Module owns no tables.
- [x] (entity) none — reuses `doctors` entities (`DoctorProfile`, `VerificationDocument`).
- [x] (request-dto) `AdminApplicationsQueryDto` (status/cursor/limit), `AdminReviewDecisionDto`
  (optional note, approve) + `RejectDecisionDto` (required non-empty note, reject),
  `SuspendRequestDto` (required non-empty reason).
- [x] (response-dto) `AdminApplicationListItemDto` (doctor + hydrated applicantName); approve/reject
  reuse `DoctorApplicationResponseDto`, suspend reuses `DoctorResponseDto`, detail reuses
  `DoctorApplicationResponseDto`.
- [x] (repository) none — all doctor data via `DoctorsService` (CLAUDE.md §3; module owns no repo).
- [x] (service) `AdminService` — listApplications / getApplication / approve / reject / suspend.
  Owns the Case-1 (approve/reject, rollback→502) and Case-3 (suspend, commit-first + must-not-degrade
  alert) transactions & failure policies. Registered via `registerAdmin` (deferred wiring).
- [x] (controller) `AdminController` — validate → service → reused DTOs → sendSuccess/sendPaginated;
  adminUserId + correlationId from the request, never client input. Registered via `registerAdmin`.
- [x] (routes) `routes.ts` — 5 routes, each `authenticate → restrictTo('admin')`; the 3 PATCHes add
  non-strict `idempotency()`. Exposes `adminRoutes`.
- [~] (mount) deferred-wiring: `registerAdmin(container)` in `lib/di/container.ts` (after
  registerDoctors) + mount `adminRoutes` at `/admin` in `src/routes.ts`. **Left for the wiring pass**
  (this build must NOT edit container/tokens/routes) — see the WIRING MANIFEST in the handoff.
- [x] (tests: unit) `tests/unit/admin/` — service business rules (approve flip+active+audit+commit;
  approve upstream-fail→502+rollback; 404; 409; idempotent already-verified; reject; suspend
  commit-first+drop+retry+alert+200; list hydrate + Case-2 degrade→placeholder); route admin-only
  401/403/200 guard (all 5 routes); PATCH idempotency replay + non-2xx-not-cached. 32 tests pass.
- [ ] (tests: integration) `tests/integration/admin.integration.test.ts` — real HTTP through the wired
  app once the mount pass lands (mock only the Identity provider). **Blocked on the mount pass.**
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa after mount.

## Notes / deviations (see spec §8)
- Contract's `DoctorApplication.doctor` (Doctor schema) has **no name field**, so Case-2 name
  hydration lands on an admin-only `AdminApplicationListItemDto.applicantName` (open question #1).
- `DoctorsService` exposes `getByPublicId` / `setVerificationStatus` / `listApplications` /
  `getMyApplication`; the admin detail + post-transition reads reuse `getMyApplication(userId)` to
  surface documents as signed URLs. No document-decision method exists on the committed
  `DoctorsService`, so approve/reject perform the status flip + audit + Identity only (per the task
  flow), not the per-document approve/reject in spec §3.3 step 2 (deferred to the doctors seam).
- Idempotency retriability (rule 12 / §8 #3) confirmed: the shared `idempotency()` caches only 2xx.
