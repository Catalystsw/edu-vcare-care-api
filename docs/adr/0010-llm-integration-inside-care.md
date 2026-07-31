---
title: "ADR 0010: Phase-2a LLM complaint parsing lives inside Care (not a separate AI service)"
owner: care-team
service: care-service
status: accepted
date: 2026-07-31
diataxis: explanation
last_verified: 2026-07-31
tags: [adr, decision, ai, llm, openai, phase-2a, scope, deviation]
related: [future, api, security-and-privacy, adr-0011, adr-0012]
---

# ADR 0010 — Phase-2a LLM complaint parsing lives inside Care (not a separate AI service)

- **Status:** Accepted • **Date:** 2026-07-31 • **Deciders:** care-team + the user (project owner)

## Context
The hub PRD §12 and this repo's [`architecture/future.md`](../architecture/future.md) §1 both state
that Phase-2 AI is delivered as a **third service** ("AI & Retrieval"): different dependencies (vector
store, model providers), a different cost profile (per-token), different scaling behavior, and tools
that call Care's internal API over the existing service-token flow.

Phase 2a needs only **one** of the five PRD capabilities — LLM complaint parsing — and only its
non-retrieval half: no vector store, no embeddings, no tool calling, no corpus. Standing up a third
repo, its deployment, its own service-token client and its own `/internal` consumption of Care in
order to ship one synchronous, stateless call is a large amount of platform work for a build whose
purpose is learning the LLM-integration concerns themselves (prompt-injection defense, structured
outputs, spend control, provider failure policy).

This also collides with the locked stack (CLAUDE.md §2): the `openai` SDK is a new runtime dependency.

## Decision
Build Phase-2a complaint parsing as a **module inside Care** — `src/app/ai/` plus a provider seam at
`src/lib/llm-client/` — rather than as the separate service the PRD describes. **This is a deliberate
deviation for a learning build, decided with the user, not an oversight.**

Constraints that make it reversible, and that are binding:

- **One provider seam.** `src/lib/llm-client/` is the only folder that imports `openai`; a provider
  object, message, or prompt never escapes it. The module talks to it through one method returning
  typed outcomes.
- **A one-way dependency edge.** `ai → specialties` (slug allow-list) and `ai → audit`. **Nothing
  depends on `ai`.** `src/app/ai/**` is imported only by `src/routes.ts` (mount),
  `src/lib/di/container.ts` (register) and `scripts/purge-ai-inferences.ts` (retention). Enforced by
  an architectural unit test.
- **`/api/health` never probes the provider**, so an OpenAI outage can never fail readiness or
  trigger a task replacement.
- **Its own kill switch** (`AI_ENABLED`, default `false`) and its own spend guard
  ([ADR 0012](./0012-token-budget-reserve-reconcile.md)), so the AI surface can be turned off without
  touching any Care core path.
- **The `openai` SDK is justified narrowly:** it is the official provider SDK, confined to one folder
  behind one interface, and implies no ORM or competing abstraction. `maxRetries: 0` — the retry
  policy is ours, so a hidden SDK retry storm cannot multiply spend.

## Consequences
- ➕ One repo, one deploy, one migration path; the LLM concerns (injection defense, structured
  outputs, token budget, breaker, retention) get built and tested rather than the platform plumbing
  around them.
- ➕ No service-token round-trip for something Care can compute locally; the specialty allow-list is
  an in-process service call rather than an HTTP hop.
- ➖ **Care's blast radius grows.** A per-token cost profile, a third-party availability dependency
  and a very different scaling shape now live inside a Tier-1 service. The mitigations above (kill
  switch, budgets, breaker, one-way edge, health check untouched) are what keep that bounded — they
  are load-bearing, not decoration.
- ➖ **Two platform-altitude documents now disagree with reality** and must be amended: the hub PRD
  §12 (a hub PR — this repo must not edit hub docs by hand) and, service-side,
  [`architecture/future.md`](../architecture/future.md) §1 (amended in the same pass as this ADR).
- ➖ A deviation from the locked stack (CLAUDE.md §2) is now precedent; it is scoped to this one SDK
  in this one folder and should not be read as general permission.
- ➖ Care's runbook now carries provider-shaped operations (budgets, model pin, purge job) that a
  Care on-call previously had no reason to know.

## The extraction path (if Phase 2b needs the separate service)
The module was shaped so it can be lifted without touching Care's core:

1. Move `src/lib/llm-client/**`, `src/app/ai/**`, the `ai_inferences` migration and
   `scripts/purge-ai-inferences.ts` into the new service.
2. Replace the in-process `SpecialtiesService.resolveBySlug` call with `GET /specialties` over the
   service-token flow (hub ADR 0003) — the only cross-boundary call the module makes besides audit.
3. Replace the in-process `AuditService.record` with Care's audit surface, or give the AI service its
   own audit table (it writes only its own rows today).
4. Delete the `/ai/*` mount and the `registerAi` line from Care. **No other Care file changes** —
   that is exactly what the "nothing depends on `ai`" test protects.

The trigger to do this is a Phase-2b capability that actually needs the different substrate: a vector
store (ICD-10, help RAG) or tool calling with real state changes (booking agent).

## Alternatives considered
- **Build the separate AI service now (as the PRD says).** Correct destination, wrong time: a new
  repo, deployment, CI, service-token client and `/internal` consumption for one stateless call.
  Deferred, not rejected — the extraction path above is the route back.
- **Defer complaint parsing entirely until the AI service exists.** Ships nothing and learns nothing
  about the LLM concerns, which is the point of this phase.
- **Call OpenAI inline from the discovery module.** Rejected outright: it would put a per-token,
  third-party dependency directly on a hot core path, which the one-way-edge rule exists to prevent.
