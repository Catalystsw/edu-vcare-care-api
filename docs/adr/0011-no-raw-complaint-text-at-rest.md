---
title: "ADR 0011: No raw complaint text at rest — only input_sha256 + input_chars"
owner: care-team
service: care-service
status: accepted
date: 2026-07-31
diataxis: explanation
last_verified: 2026-07-31
tags: [adr, decision, ai, privacy, pii, retention, security]
related: [security-and-privacy, data-model, adr-0010, adr-0012]
---

# ADR 0011 — No raw complaint text at rest (only `input_sha256` + `input_chars`)

- **Status:** Accepted • **Date:** 2026-07-31 • **Deciders:** care-team

## Context
Complaint parsing takes a patient's free-text description of their symptoms. That text is the most
health-sensitive string the platform handles outside `medical_records` — and unlike a medical record
it arrives **before** any clinical relationship exists, is written by the patient rather than a
clinician, and is attached to no consultation.

The obvious implementation stores it: a `complaint_text` column makes debugging a bad parse trivial,
lets you replay a prompt change against real inputs, and gives product a corpus. But that column
would be a **shadow clinical record** — health data with none of the protections the clinical rules
give `medical_records` (completed-consultation-only, assigned-doctor-only, append-only after 24h,
audited access, patient-read-own). It would also appear in logs, in provider-error messages (an
OpenAI `APIError` can embed the serialized request body in its `message`), and in audit metadata,
each of which is a separate leak surface with its own review burden.

Care already has a rule that clinical data and PII never enter the log stream (CLAUDE.md §8). The
question was whether the AI spend record is an exception.

## Decision
**It is not.** The `ai_inferences` row persists only two input-derived values:

- **`input_sha256`** — lowercase hex SHA-256 of the *normalized* complaint (`CHAR(64)`, pattern-CHECKed),
- **`input_chars`** — the code-point length of that same normalized value.

The complaint text is stored **nowhere**: not in a column (the table has no text column at all), not
in a log line, not in audit metadata, and not in a provider-error message. Concretely:

- **The audit entry carries scalars only** — status, counts, urgency, hashes, token counts. Symptom
  *counts* are permitted; symptom *strings* are not.
- **Provider errors reach the logger only through `sanitize.ts`'s `toSafeLogFields(err)`**, a fixed
  allow-list of scalars (`provider`, `errName`, `providerStatus`, `providerCode`, `providerType`,
  `requestId`, `retryAfterMs`). `err.message`, `err.stack`, `String(err)` and `JSON.stringify(err)`
  are never logged for a provider error, and a raw SDK error never leaves the seam.
- **Every `AppError` message in the module is a fixed constant**, never interpolated with provider
  text, model output, or the complaint — the global error handler prints `err.message`, so an
  interpolated message would be a leak channel straight to the client.
- **`store: false` on every provider call**, so no copy is retained in an OpenAI-side dashboard.
- **The row is hard-deleted after `AI_RETENTION_DAYS` (default 30)** by `npm run purge:ai`. There is
  no `deleted_at`: a soft delete would keep the fingerprint forever and defeat the window. This is a
  deliberate, documented exception to the soft-delete rule, which CLAUDE.md §7 scopes to profiles and
  records — an advisory spend record is neither.

**One deliberate exception, stated plainly:** the model-authored **symptom labels** *are* stored, in
`ai_inferences.output.symptoms` — at most 10 bounded labels of ≤80 characters, schema-constrained.
That is not the complaint: the patient's sentence is nowhere, and the labels are what makes the
history row useful at all. Manual QA confirmed a grep for the complaint's distinctive words returns
0 rows across `ai_inferences` and `audit_logs`, while the labels are (correctly) present.

## Consequences
- ➕ No shadow clinical record. The most sensitive string in the flow exists only for the duration of
  the request.
- ➕ The leak surface is small and reviewable: one hash, one integer, one bounded label array — and a
  single sanitizer function that a unit test pins (given an SDK error whose message embeds the
  complaint, no logger call contains any substring of it).
- ➕ The hash doubles as the content-cache key and as a duplicate-spend forensics key, so "has this
  exact complaint been parsed before, and what did it cost?" is answerable without storing text.
- ➖ **A bad parse cannot be replayed exactly.** When a user reports a wrong urgency or a wrong
  specialty, the only evidence is the hash, the counts, the stored output and the
  (`model`, `promptVersion`) pair. Debugging is reproduce-by-description, not replay — and after 30
  days even the fingerprint is gone.
- ➖ **No prompt-regression corpus.** A prompt or model change cannot be evaluated against real
  historical inputs; evaluation needs a separately-consented, purpose-built dataset.
- ➖ Duplicate-content analysis is hash-equality only — near-duplicates and paraphrases are invisible,
  which is also why the content-hash cache only ever helps on byte-identical (post-normalization)
  text.

## Alternatives considered
- **Store the complaint with a short TTL (e.g. 7 days).** Replayable, and still deletes eventually —
  but it is health data at rest with none of the clinical-record protections, and it would have to be
  kept out of logs and audit metadata anyway. The debugging gain did not justify creating the record.
- **Store an encrypted/redacted complaint.** Encryption at rest does not change what the row *is*;
  redaction of free-text symptom prose is unreliable and would still leave a text column that logs
  and error paths must be audited against.
- **Store only for failed/refused rows.** The rows most likely to contain the material worth
  protecting (a refusal often means the text was distressing or self-harm-related). Rejected.
