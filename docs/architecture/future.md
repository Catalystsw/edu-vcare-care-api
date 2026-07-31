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

### 1.1a Amendment (2026-07-31, second pass) — Phase 2b also shipped inside Care

> The §1.2 table below previously listed **ICD-10 suggestion** as *"deferred — needs a vector
> store"*, and §"The extraction path" in [ADR 0010](../adr/0010-llm-integration-inside-care.md) named
> a vector store as **the trigger to extract**. **That trigger has now fired and was knowingly not
> acted on** — see [ADR 0013](../adr/0013-vector-store-inside-care.md).

Phase 2b ships `src/app/ai/icd10/` plus `src/lib/llm-client/embeddings.ts` and one table,
`icd10_codes` (98,186 ICD-10-CM FY2026 entries, `halfvec(1536)`, partial HNSW). It exposes one
doctor/admin endpoint, `GET /ai/icd10/search`.

Why it still does not change Care's shape:

- **Retrieval only** — no LLM at request time, no RAG answering, no tool calling.
- **Advisory only** — no AI output reaches a `medical_records` clinical field, there is **no FK**
  between `medical_records` and `icd10_codes`, and `records` does **not** call the module.
- **The provider seam did not widen** — `embeddings.ts` is in the *same folder* as `llm-client.ts`,
  so ADR 0010's one-folder-imports-`openai` invariant stays literally true (and the architectural
  test now asserts the directory, not just the file list).
- **Its own kill switch, budget and breaker** (`ICD10_SEARCH_ENABLED`, `EMBEDDINGS_*`), independent
  of `AI_ENABLED` — either surface can be turned off alone.
- **No new data at rest** — the doctor's query is never persisted, logged, or used as a cache key
  ([ADR 0011](../adr/0011-no-raw-complaint-text-at-rest.md), extended).

The honest costs, stated rather than glossed: Care's database grows by **~520 MiB**, its Postgres now
requires the **pgvector image**, and **ADR 0010's stated extraction trigger has fired once without
being acted on** — each deferral makes the next easier. The sharpened trigger is now a capability
needing Care's **own** data in the vector store (help RAG over `help_articles`, pre-consult
summarization) or tool calling with real state changes.

**Known limitation** ([ADR 0014](../adr/0014-icd10-cm-source-and-lay-term-gap.md)): lay synonyms are
**not in the CDC source** — `"heart attack"` appears 0 times in the alphabetic index and 0 times in
the order file. The lay → clinical bridge rests entirely on the embedding model and is
**unvalidated** until the eval set runs.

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
| ICD-10 suggestion | embeddings retrieval **+ a RAG layer** over it | **shipped in Care (Phase 2b + 2c)** — `GET /ai/icd10/search` and `POST /ai/icd10/ask` | advisory only; grounded in the retrieved shortlist (an invented code is a 502); the assigned doctor sets `diagnosis_code`; no FK, no `records → ai` edge |
| Help RAG | retrieval-augmented answers over `help_articles` | **not built — reserved as a student exercise.** The retrieval + grounded-generation pattern is fully demonstrated by ICD-10 (Phase 2c); this adds a different corpus, not a different technique — and being Care's OWN data, it is the capability that would trigger extraction | non-clinical; cites source articles |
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
