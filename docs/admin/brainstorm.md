---
title: "Admin module — Brainstorm (verification & suspension)"
owner: care-team
service: care-service
module: admin
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, admin, verification, suspension, us2, brainstorm]
related: [spec, ../prd/phase-1, ../architecture/integration-and-resilience, ../adr/0003-degrade-vs-must-not-degrade-cross-service]
---

# Admin — Brainstorm (US2)

> Pointer note. The design is fully worked in **[`spec.md`](./spec.md)** — this file records intent only.

**Intent.** US2 gives admins the review desk: list/inspect doctor applications, approve or reject them
(**Case 1** — synchronous Identity `active`/`rejected`), and suspend a doctor (**Case 3** — must-not-degrade
Identity `suspended` + immediate search-drop). The module owns **no tables** — it drives the `doctor_profiles`
+ `verification_documents` owned by the `doctors` module (US1) through `DoctorsService`, records every action
via `AuditService`, and calls Identity through `lib/identity-client` (`IdentityClient`).

**Key tensions (resolved in the spec).**
- **Approve/reject consistency** — flip Care state + call Identity so a `502` is retriable and idempotent,
  never leaving Care and Identity disagreeing (spec §4, the transaction-wraps-the-upstream-call ordering).
- **Suspend must-not-degrade** — Care suspends locally first (durable, off-search), then drives Identity with
  retry + alert; the call is never swallowed and the HTTP response is `200` even while a durable retry is
  pending (contract declares no `502` on suspend).
- **Case 2 hydration on the admin list** — the contract's `DoctorApplication` carries no applicant-name
  field, so name hydration has nowhere to land (spec §8 open question — contract wins).

**Seams consumed:** `DoctorsService` (doctor/document reads + verification-status transitions),
`AuditService.record` (US1), `IdentityClient.setUserStatus` / `getUsersByIds` (US2, specced in parallel).
