---
title: Care Service — Future (Phase-2 AI & Events)
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, future, ai, events, explanation]
related: [system-design, medical-records, integration-and-resilience]
---

# Future (out of MVP scope)

What Care deliberately does **not** build yet, recorded so the boundary stays intentional. Nothing
here is in the MVP; see CLAUDE.md §18–§19.

## 1. The Phase-2 AI service (separate service)
AI is **not** a module inside Care — it is a **separate future service**. Care stays the system of
record; the AI service reads/writes through Care's API and produces **drafts only**. The governing
rule: **every AI clinical artifact is a draft the doctor confirms**, and red-flag symptoms escalate
to a human. Candidate capabilities:

| Capability | What it does | Guardrail |
|---|---|---|
| Complaint parsing | structure a patient's free-text complaint at booking | draft; doctor confirms; red-flags escalate |
| Pre-consult summary | summarize history for the doctor before the session | draft; never overwrites the record |
| ICD-10 suggestion | embeddings-based diagnosis-code suggestions | suggestion only; the assigned doctor sets `diagnosis_code` |
| Help RAG | retrieval-augmented answers over `help_articles` | non-clinical; cites source articles |
| Booking agent | conversational discovery→booking | uses the same public API + guards; no privileged path |

No AI output is ever written to a `medical_records` clinical field without the assigned doctor's
explicit confirmation (§13.14–§13.16 still hold).

## 2. Events / AsyncAPI (future)
The MVP **emits no events** (service card "Emits: none"). Notifications (e.g. booking confirmation
email) are async and **never block a booking**. When the platform message bus lands (platform
baseline defers it), Care would emit domain events (e.g. `consultation.booked`,
`consultation.completed`, `doctor.suspended`) declared in a future `contracts/asyncapi.yaml`, and the
notification service would consume them. Until then, any cross-service reaction goes through the
explicit HTTP integration in [integration-and-resilience.md](./integration-and-resilience.md).

## 3. Explicitly out of scope (CLAUDE.md §19)
Authentication/account state (Identity) · payments/refunds/insurance · prescriptions/e-pharmacy ·
lab orders/results · the video infrastructure itself (a third-party room provider is assumed) · chat
between consultations · ratings/reviews · SMS/WhatsApp · group practices/clinic accounts · mobile
apps · waiting lists.
