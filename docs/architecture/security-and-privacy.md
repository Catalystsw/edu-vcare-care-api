---
title: Care Service — Security & Privacy
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, security, privacy, rbac, audit, explanation]
related: [medical-records, integration-and-resilience, api]
---

# Security & Privacy

Care holds medical data, so security is stricter than the platform baseline. Rules trace to
CLAUDE.md §15; see the `rbac-ownership-guard` skill for the implementation playbook.

## 1. RBAC + ownership on every endpoint (deny-by-default)
Every route is guarded. The **role** comes from the verified JWT; **ownership** is resolved
server-side from the data, never from a request field or header. Access is denied unless explicitly
granted.

| Role | Reaches |
|---|---|
| Patient | own profile, own consultations, own records (read-only clinical) |
| Doctor | own profile/schedule/consultation-types, and records of patients they have **consulted** (verified by query) |
| Admin | verification, suspension, bookings, help, audit — **never clinical notes** |

## 2. Trust the token, never the header
The acting user is always the **verified JWT subject**. `X-User-Id` and similar are never trusted —
that includes internal calls, where the service token authenticates the *caller service*, not an end
user. User JWTs are validated locally against Identity's shared public key.

## 3. `/internal/*` isolation
`GET /internal/doctors/:userId/summary` accepts **only** a scoped bearer **service token** and is
**network-isolated**; a user token is rejected. It exposes non-clinical summary data only.

## 4. 404, not 403, on cross-owner access
Accessing a sensitive resource you don't own returns **`404 Not Found`, not `403 Forbidden`** — the
service does not confirm the existence of a record, consultation, or profile you're not entitled to
see. This applies to records, consultations, and patient profiles.

## 5. Clinical confidentiality
- **Admins never read clinical notes** (§13.19). Clinical fields are produced only on the
  patient-owner and assigned-doctor DTO paths (see [medical-records.md](./medical-records.md)).
- **Every clinical-record access is audited** to `audit_logs` — read, create, amend, attachment.
  Audit metadata is ids/context only.
- **No clinical data or PII in logs, ever** (§8). Clinical access is recorded in the audit trail, not
  the log stream.

## 6. Signed, expiring URLs for files
Verification documents and record attachments are stored by key and served only as **signed,
expiring URLs** to an authorized viewer. Raw storage URLs never leave the service and never appear in
logs.

## 7. Eligibility as a safety gate
Only `verified` + `active` + `accepting` doctors are discoverable or bookable; suspension removes a
doctor from search immediately and revokes their sessions (must-not-degrade —
[integration-and-resilience.md](./integration-and-resilience.md)). Patients need a **verified email**
(JWT `status`) before booking.

## 8. Input & rate limiting
All request bodies pass `validateBody(DTO)` (class-validator, whitelist). Public search is
**rate-limited**. Knex parameterization guards against SQL injection; no string-built SQL on user
input.

## 9. Error envelope (no leakage)
Errors use the shared envelope `{ success:false, error:{ code, message, correlationId } }`. Messages
are stable and non-revealing; the `correlationId` ties a client-visible error to the audited/logged
server-side context without exposing internals.
