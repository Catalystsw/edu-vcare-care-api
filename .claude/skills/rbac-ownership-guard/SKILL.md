---
name: rbac-ownership-guard
description: Use when adding or reviewing any endpoint that must enforce who-can-do-what — role checks, resource ownership, or clinical-record access. Covers deny-by-default guards, the permissions matrix, role vs ownership, the doctor↔consulted-patient relationship, admin's clinical-notes exclusion, never-trusting-client-supplied-ids, and audited clinical access.
---

# RBAC & ownership guard

Authentication answers "who are you"; **authorization** answers "may you do this to THIS resource". Every endpoint enforces **both a role check and an ownership check**, and defaults to **deny**. Getting one right and skipping the other is the most common real defect in this domain.

## The two checks (both, every time)
1. **Role** — from the verified JWT claim (`role` ∈ `patient | doctor | admin`). Never from the body or a header.
2. **Ownership** — the resource belongs to (or is legitimately reachable by) the acting user, resolved **server-side** from the verified `user_id`. Never trust a client-supplied `userId`, `patientId`, `X-User-Id`, etc. for authorization — those are inputs to spoof.

Order the guards: `authenticate → requireVerifiedEmail (where required) → requireRole(...) → requireOwnership(...)`. If any fails, deny.

## Permissions matrix (source: PRD §9)
| Capability | Patient | Doctor | Admin |
|---|:--:|:--:|:--:|
| Search doctors | ✅ | — | ✅ |
| Book own consultation | ✅ | — | — |
| Reschedule / cancel **on behalf** | — | — | ✅ |
| Manage own schedule & pricing | — | ✅ | — |
| Join session | ✅ own | ✅ own | — |
| Write medical record | — | ✅ own | — |
| Read clinical records | own | ✅ consulted | — |
| Approve / reject doctor applications | — | — | ✅ |
| Suspend accounts | — | — | ✅ |
| Manage specialties & help articles | — | — | ✅ |

## Ownership rules per role
- **Patient** — only their own consultations, records, and profile. Never writes clinical fields. A record read is scoped `WHERE patient_id = :me AND deleted_at IS NULL`.
- **Doctor** — their own schedule/pricing/consultations; and the records of **patients they have actually consulted** — verify the relationship with a real query (a completed consultation between this doctor and this patient), not a claim or a guess.
- **Admin** — verification, suspension, bookings on-behalf (with a recorded reason), specialties, and help content. **Admins never see clinical notes** — no admin path may read `medical_records` clinical fields. This is a hard exclusion, not a default that can be toggled.

## Clinical access is audited
Every read and write of a medical record is written to `AuditLog` (`actor_user_id`, `action`, `entity_type`, `entity_id`, `metadata`) — §11 privacy / §8 rule 15. No clinical data or PII goes into application logs; the audit trail is the record of access, not `console`.

## Patterns
- Resolve ownership in the **service** via a scoped query, not by fetching-then-comparing in the controller (`SELECT … WHERE id = :id AND patient_id = :me`). If it returns nothing, the caller doesn't own it.
- **Return `404`, not `403`, for cross-owner access** to a resource whose existence is itself sensitive (another patient's record/consultation) — a `403` leaks that the id exists. Use `403` only when the resource is legitimately visible but the *action* is forbidden.
- Terminal-state and policy-window rules (cancel/reschedule windows, `no_show` timing, append-only-after-24h) are ownership-adjacent authorization — enforce them in the service, tested per §8.

## Anti-patterns
- ❌ Role check without an ownership check ("is a doctor" ≠ "is THIS patient's doctor"). ❌ Trusting `body.userId` / `X-User-Id` for authz. ❌ Any admin path that can read clinical notes. ❌ `403` that leaks the existence of another user's resource. ❌ Writing clinical data or PII to logs instead of `AuditLog`. ❌ A patient endpoint that can write clinical fields.
