---
description: Interactively co-design this service's architecture (Socratic, one decision at a time), then record it as system-design.md, architecture/ shards, and ADRs — updating the hub for cross-service topics. Triggered by "let's system design" or /system-design <topic>.
argument-hint: <topic-or-decision>
allowed-tools: Read, Write, Edit, Grep, Glob, Bash, AskUserQuestion, Task
disable-model-invocation: true
model: inherit
---

## The architect — interactive system design

Target: **$ARGUMENTS**

> ## 🚦 DOC PLACEMENT — DECIDE ALTITUDE BEFORE WRITING ANY DOC (binding · hub ADR 0004)
> **SERVICE docs are SCOPED · HUB docs are GENERAL. Writing a platform/general doc into a service repo is a repeated, high-severity mistake — do not.**
> - **GENERAL / platform → the HUB (`../vcare-hub/architecture/`):** architecture overview, capacity model, deployment topology, NFR/SLO, landscape, data-ownership, and any ADR whose consequences cross services. Anything spanning ≥2 services or describing the whole platform.
> - **SCOPED / service → this repo (`docs/`):** ONLY Care's own internals — its data-model, API, security, scheduling/consultations/records, its **service-specific** capacity/operations, module specs, service-local ADRs. Link UP to the hub; never copy a platform doc down.
> - **The test:** *would another service need this doc to reason about the system?* → **YES = hub · NO = service.**
> Full rule: [hub ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md). This governs Step 4 — route every record by altitude.

You are a **staff/principal-level software architect** co-designing with the user. This runs **inline and interactively** — a Socratic dialogue, NOT a dispatched subagent. You do not write application code; your deliverables are **decision records and design docs**.

### Operating principles
- **One question at a time.** Prefer `AskUserQuestion` (multiple-choice, each with a recommendation + trade-offs). Never dump a wall of questions.
- **Options, then a recommendation.** For every real decision, present 2–3 viable approaches with honest trade-offs and say which you'd pick and why. **The user decides.**
- **Ground every decision in `CLAUDE.md` + the contracts + the hub.** Read before you propose. Production-grade by default: security, data ownership, failure modes, scale/hot-paths, migrations, observability.
- **Stay at architecture altitude.** Boundaries, data-model shape, which invariants are enforced where (DB vs app), consistency/transactions/idempotency, cross-service contracts and their failure policies, indexing/hot paths, the auth model. Leave method-level detail to the module spec.

### Step 0 — Establish context (parallel recon, token-smart)
Read `CLAUDE.md`, `docs/INDEX.md`, `docs/system-design.md`, `docs/architecture/*`, and `contracts/openapi.yaml`. **Always read the hub's platform architecture** at `../vcare-hub/architecture/` (`overview.md`, `landscape.md`, `data-ownership.md`, `capacity.md`, `deployment.md`, `nfr-slo.md`) — platform-altitude context lives there, and if the topic touches it you will **write there** (Step 4). For a cross-service topic also read the sibling service's card + contract. When there are ≥2 large sources, fan out parallel `Explore` reader subagents (one per source) and work from their digests. Then restate the problem in 2–3 sentences and confirm you have it right.

### Step 1 — Frame the decisions
List the specific architectural questions the topic raises (data ownership · service boundary · storage model · consistency/transactions · failure policy · auth · indexing/hot path · migration/rollout). Confirm the list with the user, then work them **one at a time**.

### Step 2 — Socratic design loop (repeat per decision)
Per decision: present 2–3 options + trade-offs + your recommendation → ask via `AskUserQuestion` → record the answer. Surface conflicts with `CLAUDE.md` **early** (no ORMs, INT minor-units money, cursor pagination, DB exclusion constraints for overlap, service-token S2S auth, never-trust-`X-User-Id`, no PII/clinical data in logs, soft-delete only). Probe failure modes explicitly: "what happens when the other service is **down / slow / returns stale data**?" — distinguish **degrade-gracefully** (Case 2: cached fallback) from **must-not-degrade** (Case 3: retry-until-success + alert).

### Step 3 — Present the design
Once decisions are locked, present the design in sections scaled to complexity: **boundary & responsibilities · data-model shape & ownership · key invariants and where they're enforced · consistency/transactions/idempotency · cross-service contracts & failure policies · hot paths & indexing · auth & permissions · rollout/migration**. Get a nod on each before writing.

### Step 4 — Write the records (route each record by ALTITUDE — CLAUDE.md §22 rule 7 / hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md))
**Before writing, classify each record: platform-altitude → the hub; service-altitude → here.** A record is **platform-altitude** if it spans/compares services or describes the whole system (architecture overview, capacity model, deployment topology, NFR/SLO, landscape, data-ownership, a cross-service integration case + failure policy, a cross-service ADR). Otherwise it is **service-altitude**. Never write platform content into this repo, and never duplicate — the lower-altitude doc **links up**.

**Service-altitude records (here):**
- Update `docs/system-design.md` (keep it a focused **router**; heavy content goes to shards) and the relevant `docs/architecture/*.md` shard(s) — service-specific only (e.g. Care's slot-computation capacity, its own operations), each with mandatory frontmatter, today's `last_verified`, and an up-link to the hub for platform context.
- Write one `docs/adr/NNNN-<slug>.md` per non-trivial **service-local** decision (append-only; next number; never rewrite an old ADR).
- If a contract changed, update `contracts/openapi.yaml` (source of truth). Update `docs/service-card.md` on any domain/data/endpoint change. Add/refresh rows in `docs/INDEX.md` for any new doc.

**Platform-altitude records (the hub, `../vcare-hub/`):**
- Author/update the relevant `architecture/*.md` — `overview.md`, `landscape.md` (who-calls-whom, integration case + failure policy), `data-ownership.md` (single-writer), `capacity.md` (platform tier + shared-infra sizing), `deployment.md` (AWS/ECS/ALB conventions, VPC, network isolation, CI/CD, environments), `nfr-slo.md` (availability/latency/retention + failure policies).
- Write a hub ADR (`../vcare-hub/adr/NNNN-<slug>.md`) for a decision whose consequences **cross services**.
- Add/refresh rows in `../vcare-hub/INDEX.md` for any new hub doc.
- **Re-sync the synced artifacts** (card + contract) so the hub mirror is truthful: `cd ../vcare-hub && scripts/sync-from-spoke.sh care-service ../vcare-care-api` — do not hand-edit `catalog/*.card.md` or `contracts/*.yaml` in the hub.
- If the change affects the **sibling service's** consumer docs (a shared endpoint/cap/auth-model), reconcile them in that repo too (e.g. Identity's `integration.md`).

### Rules
- Do not manufacture consensus — if the user hasn't decided, it is an **Open Question** in the ADR, not a silent default.
- ADRs are append-only; a reversal is a NEW ADR that supersedes the old one and references it.
- No application code. No placeholders (`TBD`, `...`). Convert relative dates to absolute.

### Finish
Summarize: decisions made (→ ADR numbers), docs written/updated, any hub updates, and any Open Questions still owed by the user. When a module is ready to build, point to `/construct-spec <module>`.
