---
title: Care Service — Medical Records
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, medical-records, clinical, audit, privacy, explanation]
related: [consultations-lifecycle, security-and-privacy, data-model]
---

# Medical Records

The clinical core, and the most tightly guarded data in the service. Rules trace to CLAUDE.md
§13.13–§13.16 and §15.

## 1. A record exists only for a completed consultation
`POST /consultations/:id/record` is rejected unless the consultation's status is `completed`
(§13.13). There is at most **one** record per consultation
(`uq_medical_records_consultation_id WHERE deleted_at IS NULL`).

## 2. Only the assigned doctor writes it
The writer must be the consultation's **assigned** doctor (§13.14). No other doctor — not even one
who has consulted the same patient elsewhere — can write or amend this record. Ownership is resolved
server-side from the consultation, never from a request field.

## 3. Append-only after 24h (amendments, never overwrite)
- **Within 24h** of creation, `PATCH /records/:id` edits the record in place (correcting fresh notes).
- **After 24h** the clinical fields freeze. A correction is an **amendment** — an appended,
  attributed, timestamped addition — **never a silent overwrite** (§13.15). The prior text is always
  preserved; the record is a clinical-legal document, so history is immutable.

## 4. Patients read, never write clinical fields
A patient can read **their own** records (`GET /records/:id`, `GET /patients/:id/records` for
`:id = self`) but can never write a clinical field (§13.16). Patient-editable data lives on
`patient_profiles` (allergies, chronic conditions), not on the record.

## 5. Admins never see clinical notes
Admins manage verification, suspension, bookings, and help — **never clinical notes** (§15, §13.19).
Clinical fields (`examination_notes`, `diagnosis_text`, `treatment_plan`, …) are omitted from any
admin-reachable path and from the `/internal/*` summary. This is enforced at the DTO layer: the
clinical response shape is only ever produced on the patient-owner and assigned-doctor code paths.

## 6. Every clinical access is audited
Every read, create, amend, and attachment change on a record writes an `audit_logs` row
(`actor_user_id`, `action`, `entity_type='medical_record'`, `entity_id`, `metadata`). The audit
metadata carries **ids and context only — never clinical content or PII** (§8, §15). Auditing is not
optional and not best-effort: if the audit write fails, the access fails.

## 7. Attachments via signed, expiring URLs
`record_attachments.file_url` (and verification documents) are storage keys, never public URLs. They
are served only as **signed, expiring URLs** to an authorized owner/assigned-doctor (§15). A raw
storage URL is never returned in an API response or written to a log.

## 8. Access matrix
| Actor | Read clinical | Write / amend | Attachments |
|---|---|---|---|
| Assigned doctor | ✅ (audited) | ✅ (edit < 24h, amend ≥ 24h; audited) | ✅ (audited) |
| Record's patient | ✅ own only (audited) | ❌ | read own (signed URL) |
| Other doctor | ❌ (404) | ❌ | ❌ |
| Admin | ❌ never clinical | ❌ | ❌ |

Cross-owner access to a record returns **`404`, not `403`** (§15) — the service does not confirm the
existence of a record you may not see. See [security-and-privacy.md](./security-and-privacy.md).
