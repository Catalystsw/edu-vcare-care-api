---
title: "ICD-10 module — Tasks (Phase 2b + 2c)"
owner: care-team
service: care-service
module: icd10
status: in-progress
diataxis: reference
last_verified: 2026-07-31
tags: [module, icd10, tasks, phase-2b, phase-2c]
related: [spec, brainstorm]
---

# ICD-10 — Tasks (Phase 2b)

Tracking issue **#25**. Build order per CLAUDE.md §18. `[ ]` → `[~]` → `[x]`.

## Schema & infra
- [x] Migration `20260731000000_create_icd10_codes.ts` — `vector` extension, `icd10_codes`, `halfvec(1536)`, partial HNSW
- [x] `docker-compose.yml` + `.github/workflows/ci.yml` → `pgvector/pgvector:pg16`
- [x] `.gitignore` the `.icd10-cache/` download cache

## Provider seam
- [x] `src/lib/llm-client/embeddings.ts` — `EmbeddingsClient`, own breaker, order-preserving batch validation
- [x] `EmbedOutcome` in `lib/llm-client/types.ts`; `TOKENS.EmbeddingsClient`; container registration
- [x] `src/lib/config/env.ts` — `OPENAI_EMBEDDING_*`, `ICD10_*`, `EMBEDDINGS_*`; `OPENAI_KEY` required when either AI surface is on

## Module (`src/app/ai/icd10/`)
- [x] `types.ts`, `enums`-free vocabulary, `errors.ts`, `tokens.ts`
- [x] `chunk.ts` — the chunk template + `chunkSha256`
- [x] `code-pattern.ts` — normalization, exact-code detection, dotted/dotless conversion
- [x] `entity/icd10-code.entity.ts`
- [x] `dto/icd10-search-query.dto.ts`, `dto/icd10-search-response.dto.ts`
- [x] `repository/icd10-code.repository.ts` — exact lookup, children, cosine kNN, catalog check
- [x] `service/icd10-spend-guard.service.ts` — reserve/reconcile + query cache
- [x] `service/icd10-search.service.ts` — the guard order
- [x] `controller/`, `routes.ts` (doctor+admin, two fail-closed limiters), `register.ts`
- [x] Mounted at `/ai/icd10` in `src/app/ai/routes.ts`; registered in `lib/di/container.ts`

## Ingestion
- [x] `ingest/download.ts` — pinned URLs, checksum, disk cache, dependency-free ZIP reader
- [x] `ingest/order-file.ts` — fixed-width parser (98,186 entries)
- [x] `ingest/tabular.ts` — hierarchy + inclusion terms
- [x] `ingest/index-file.ts` — alphabetic-index reverse map
- [x] `ingest/build.ts` — merge + ancestor inheritance
- [x] `scripts/ingest-icd10.ts` + `npm run ingest:icd10`
- [x] `fast-xml-parser` dependency (ADR 0013)

## Tests
- [x] Unit: chunk template (18), code pattern (31), parsers (25), service guard order (16) — **93 passing**
- [x] Updated `tests/unit/ai/architecture.test.ts` for the second seam file and the second table
- [x] Live verification against real `pgvector/pgvector:pg16` + Redis + the real OpenAI API (below)
- [x] `scripts/curl-test-icd10.sh` — 25 manual-QA cases (auth/RBAC, exact-code, semantic, filters, validation, cache)
- [ ] Jest integration suite (supertest against real DB/Redis) — still to write
- [ ] `manual-qa.md` write-up of a full curl run

## Docs
- [x] `spec.md`, `brainstorm.md`, `tasks.md`
- [x] ADR 0013 (vector store inside Care), ADR 0014 (source + lay-term gap)
- [x] `docs/INDEX.md`, `architecture/future.md`, `service-card.md`, `runbook.md`
- [x] `contracts/openapi.yaml`
- [x] Hub amendments (authorized by the owner, edited directly in `../vcare-hub`): PRD §12 second amendment, hub ADR 0008, `INDEX.md`, `architecture/landscape.md`, `architecture/data-ownership.md` (which was also missing `ai_inferences` from Phase 2a)

## Phase 2c — the RAG layer (issue #26)

- [x] `prompt/icd10-ask.prompt.ts` + `prompt/icd10-ask.schema.ts` — instructions, sentinels, strict schema
- [x] `service/icd10-ask.service.ts` — retrieve → ground → answer; composes the search service
- [x] Server-side **grounding check**: recommended code and citations verified against the retrieved set
- [x] Coherence fixes: `noneFit` cleared when a code is recommended; confidence forced **down** only
- [x] `dto/icd10-ask-request.dto.ts`, `dto/icd10-ask-response.dto.ts` (candidates always returned)
- [x] `POST /ai/icd10/ask` — doctor+admin, tighter RPM, no idempotency (writes nothing)
- [x] Own kill switch `ICD10_ASK_ENABLED`, own budget family `icd10:asktok:`, own timeout
- [x] `LlmJsonRequest.timeoutMs` — per-call override (measured: 10s default timed out, 18s succeeded)
- [x] Spend guard parameterised per surface (`search` | `ask`)
- [x] Architecture test: third seam consumer + a new structural check that ALL consumers live in `app/ai`
- [x] Unit tests — 25, centred on grounding
- [x] Live demo verified against the real model (see manual-qa.md)
- [x] Contract, spec §5b, PRD amendments (hub + care), service card
- [ ] Jest integration suite — still owed (same gap as Phase 2b)

## As-built deviations from the brief

1. **The chunk's `Section:` line doubled the range** (the CDC's own `<desc>` already ends with
   `(I20-I25)`). Fixed at the time with a containment guard — then made moot by deviation 9, which
   removed the section line from the embedded text entirely.
2. **Ancestor inheritance was added.** 52% of codes (31,052 S-codes, 9,876 T-codes) have no tabular
   `<diag>` node, so hierarchy is inherited from the nearest ancestor that does. Chapter coverage
   went **48% → 100%**.
3. **Trailing-dot bug in the index parser.** `I10.-` normalized to `I10.` rather than `I10`, silently
   dropping phrasings for incomplete-code entries. Caught by a unit test; recovered 22 codes
   (20,267 → 20,289).
4. **The embeddings client is simpler than `LlmClient`.** No bespoke retry: embeddings are called
   from a cached read path and from a re-runnable script, so one bounded attempt plus the shared
   breaker is the whole policy.
5. **`halfvec` rather than `vector`**, decided during design review — halves ~575 MiB to ~288 MiB.
6. **The architecture test's table regex was digit-blind** (`[a-z_]+`), so `icd10_codes` matched as
   `icd`. Widened to `[a-z0-9_]+` — it had been silently weakened for any digit-bearing table.
7. **A dependency-free ZIP reader** instead of a zip library or shelling out to `unzip`, which is
   absent from the slim node base image.
8. **`knex.raw()` silently mangled a regex CHECK constraint.** `?` is a bind placeholder in knex, so
   `CHECK (code ~ '…(\.[0-9A-Z]{1,4})?$')` was stored by Postgres as `…{1,4})$1$` — making the
   dot-group mandatory *and* appending an unsatisfiable `$1$`, which rejected **every** code, dotted
   or not. The JS regex in `code-pattern.ts` was correct throughout, so nothing in typecheck, lint or
   the unit suite caught it; it surfaced only on inserting real rows into a live pgvector database.
   Rewritten as `{0,1}`, which is equivalent and contains no `?`.

9. **The labelled chunk format was measured and rejected — the largest correction of the build.**
   The original template embedded `Code:/Diagnosis:/Chapter:/Section:/Parent category:/Billable:`.
   Live against the real API, `heart attack` ranked **I21.9 seventh** with all scores in a 0.31–0.36
   band, because those lines are identical across whole chapters and pull every chunk toward one
   centroid. Four formats were evaluated over the full billable circulatory chapter (1,427 codes) and
   8 lay queries; **description + synonyms** won (top-5 4/8 → 6/8, MRR 0.490 → 0.507, `stroke`
   12 → 1). Not a uniform win — `blood clot in the lung` went 6 → 40 — and chunk format turned out to
   be a **second-order** effect. The full catalog was re-ingested under the new format. See
   [spec §3.2](./spec.md) and the ADR 0014 amendment.

10. **The HNSW index returned near-random results after bulk load — the worst bug of the build.**
    The migration builds the index on an empty table; ingest then inserts 98k rows and UPDATEs each
    twice. The graph degraded so badly that `type 2 diabetes without complications` returned
    `S91.156S Open bite of toe` while brute force over the same rows returned `E11.9 (0.773)` —
    and `EXPLAIN` showed a healthy Index Scan the whole time. `REINDEX` restored exact parity; the
    ingest script now does it as phase **6/6**.
11. **`ef_search=40` (pgvector's default) silently drops correct answers.** Even post-REINDEX,
    `stroke`'s true nearest neighbour `I63.9` was never visited. Added `ICD10_HNSW_EF_SEARCH`
    (default 200), applied per query with `SET LOCAL` inside a transaction so it cannot leak across
    pooled connections. `stroke` went from *not in top-10* to **rank 1**.
12. **English words matched the ICD-10 code regex.** `[0-9A-Z]` accepts pure letters, so `STROKE`
    (S + TR + OKE) was routed to the exact-code path and answered with an empty result, never
    reaching semantic search. Fixed with a `(?=.*\d)` lookahead; safe because every one of the
    98,186 codes contains a digit. 11 regression tests added.

## Verification performed (2026-07-31)

Against a real `pgvector/pgvector:pg16` container (pgvector **0.8.5**), not a mock:

- All 19 migrations apply cleanly; `icd10_codes` is created with `halfvec(1536)` and the partial
  HNSW index (`hnsw (embedding halfvec_cosine_ops) WITH (m=16, ef_construction=64) WHERE
  is_billable = true AND embedding IS NOT NULL`).
- 800 real FY2026 codes insert — every DB CHECK accepts them (after deviation 8 was fixed).
- The ingest script's `UNNEST` batch-embed statement works.
- `findByCodeDotless`, `findChildren`, `hasEmbeddedCodes` and `searchByEmbedding` all behave:
  a self-match ranks 1 at score **1.0000**, `minScore=0.99` filters to just it, and an unrelated
  query returns **nothing** rather than ten confident-looking wrong codes.
- `includeHeaders=true` widens the result set (50 vs 40) and the default set is 100% billable.
- **`EXPLAIN` confirms the repository's exact kNN query uses `idx_icd10_codes_embedding_billable`** —
  the partial HNSW index, not a sequential scan.
- Full parse of the real CDC release: **98,186 codes / 74,719 billable / 6,806 inclusion terms /
  20,289 index trails / 100% chapter coverage**, avg chunk 230 chars, zero duplicate codes.

Then, against the real OpenAI Embeddings API:

- The full catalog was ingested twice — once under the labelled format, once under the adopted one.
- `heart attack` returns an all-cardiac result set; I21.9 reaches **rank 3** (was 7).
- A nonsense query returns an **empty** list rather than ten confident wrong codes.

Still to do: a Jest integration suite, and a `manual-qa.md` write-up of a full `curl-test-icd10.sh` run.
