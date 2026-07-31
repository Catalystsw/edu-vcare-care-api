---
title: Care Service — Future (Phase-2 AI & Events)
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-31
tags: [architecture, future, ai, llm, phase-2a, events, explanation]
related: [system-design, medical-records, integration-and-resilience, adr-0010]
---

# Future (out of MVP scope)

What Care deliberately does **not** build yet, recorded so the boundary stays intentional. Nothing
here is in the MVP; see CLAUDE.md §18–§19.

## 1. Phase-2 AI — one capability shipped inside Care, four still deferred

> **Amended 2026-07-31 ([ADR 0010](../adr/0010-llm-integration-inside-care.md)).** This section
> previously asserted: *"AI is **not** a module inside Care — it is a **separate future service**."*
> That is **no longer true for Phase 2a.** The reasoning below is kept, not deleted: it is still the
> destination for the four remaining capabilities, and it is why the shipped module is shaped to be
> extractable. The hub PRD §12 carries the platform-altitude version of the same amendment.

### 1.1 What actually shipped (Phase 2a, inside Care)

**LLM complaint parsing** is built as a module **inside** Care — `src/app/ai/` plus a provider seam
at `src/lib/llm-client/` (the only folder that imports `openai`) — a deliberate learning-build
deviation recorded in [ADR 0010](../adr/0010-llm-integration-inside-care.md). It exposes two
patient-only endpoints (`POST /ai/complaint-parses`, `GET /ai/inferences`; see
[`contracts/openapi.yaml`](../../contracts/openapi.yaml)) and owns one table, `ai_inferences` — a
spend-and-outcome record, **not** a clinical record.

What keeps it from changing Care's shape:

- **Advisory only.** The output is a routing hint. It never reaches a `medical_records` clinical
  field, never becomes a diagnosis, and is never a booking input — Care produces **no AI clinical
  artifact at all** in Phase 2a, so the "draft the doctor confirms" rule has nothing to govern here yet.
- **Nothing depends on `ai`.** The edge is one-way (`ai → specialties`, `ai → audit`), enforced by an
  architectural test; `/api/health` never probes the provider.
- **No raw complaint text at rest** — only `input_sha256` + `input_chars`
  ([ADR 0011](../adr/0011-no-raw-complaint-text-at-rest.md)), 30-day hard-delete retention.
- **Spend is bounded in tokens and fails closed**
  ([ADR 0012](../adr/0012-token-budget-reserve-reconcile.md)); the whole surface is kill-switched by
  `AI_ENABLED` (default `false`) and circuit-broken.

**Known limitations, stated rather than glossed** (module detail in
[`../ai/spec.md`](../ai/spec.md) §12.3/§20 and [`../ai/manual-qa.md`](../ai/manual-qa.md)):
the deterministic red-flag backstop is **not clinically validated**, is **English-only** (the Arabic
set is owed — an Arabic complaint has only the model's judgement behind it), and matches **contiguous
phrases only**, which manual QA measured both ways: a clinically-identical paraphrase did not match,
and an unrelated phrase ("hit by a car", about a neighbour's dog) escalated a common cold to
`emergency`. Escalation today is **flag + audit + a `warn` log** — there is no notification service,
so **no human is automatically paged**.

### 1.2 Still deferred (and why the separate-service reasoning stands)

The remaining PRD §12 capabilities are **not** built, and each needs a substrate Care deliberately
does not have — a vector store, a retrieval layer, or tool definitions with real state changes. When
one of them is taken on, it is the trigger to extract the module into the separate **AI & Retrieval**
service along the path in ADR 0010, rather than to grow Care further. Care stays the system of
record; the AI service would read/write through Care's API and produce **drafts only**, with the
governing rule unchanged: **every AI clinical artifact is a draft the doctor confirms**, and red-flag
symptoms escalate to a human.

| Capability | What it does | Status | Guardrail |
|---|---|---|---|
| Complaint parsing | structure a patient's free-text complaint | **shipped in Care (Phase 2a)** — advisory routing hint only, never a clinical artifact | server-authored advisory; escalate-only red-flag backstop (English-only, unvalidated); no booking coupling |
| Pre-consult summary | summarize history for the doctor before the session | deferred — a second surface | draft; never overwrites the record |
| ICD-10 suggestion | embeddings-based diagnosis-code suggestions | deferred — needs a vector store | suggestion only; the assigned doctor sets `diagnosis_code` |
| Help RAG | retrieval-augmented answers over `help_articles` | deferred — needs a retrieval layer | non-clinical; cites source articles |
| Booking agent | conversational discovery→booking | deferred — needs tool definitions + a guard review | uses the same public API + guards; no privileged path |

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
