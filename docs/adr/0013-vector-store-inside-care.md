---
title: "ADR 0013: The Phase-2b vector store lives inside Care (pgvector), not in a separate AI service"
owner: care-team
service: care-service
status: accepted
date: 2026-07-31
diataxis: explanation
last_verified: 2026-07-31
tags: [adr, decision, ai, embeddings, pgvector, icd10, phase-2b, scope, deviation]
related: [0010-llm-integration-inside-care, 0014-icd10-cm-source-and-lay-term-gap, ../icd10/spec, ../architecture/future]
---

# ADR 0013 — The Phase-2b vector store lives inside Care (pgvector), not in a separate AI service

- **Status:** Accepted • **Date:** 2026-07-31 • **Deciders:** care-team + the user (project owner)

## Context

[ADR 0010](./0010-llm-integration-inside-care.md) put Phase-2a complaint parsing inside Care as a
deliberate, reversible deviation — and named the exact condition that would end it:

> The trigger to do this is a Phase-2b capability that actually needs the different substrate: a
> vector store (ICD-10, help RAG) or tool calling with real state changes (booking agent).

Phase 2b is ICD-10-CM code search over embeddings. **That is precisely the named trigger.** So this
ADR is not a routine extension of 0010; it is a decision to *not* act on 0010's own exit condition,
and it should be read that way.

What Phase 2b actually needs: the `vector` Postgres extension, one ~98k-row reference table with a
`halfvec(1536)` column and an HNSW index, an embeddings call, and one read endpoint. It needs no
tool calling, no agent loop, no corpus of Care-owned documents, and no new cross-service contract.

Standing up the separate **AI & Retrieval** service now would mean a new repo, deployment, CI,
service-token client and `/internal` consumption of Care — in order to serve a read-only lookup over
a **public, static, CDC-published code list that contains no Care data at all**. The catalog is not
Care's data in any meaningful sense; it is a reference table that happens to need a vector index.

## Decision

Build Phase-2b ICD-10 search as a **sub-module inside Care** — `src/app/ai/icd10/` plus
`src/lib/llm-client/embeddings.ts` — with pgvector in Care's own database.

The constraints that keep it reversible, and that are binding:

- **The provider seam does not widen.** `embeddings.ts` lives in the **same folder** as
  `llm-client.ts`, so ADR 0010's "`src/lib/llm-client/` is the only folder that imports `openai`"
  stays literally true. The architectural test now asserts both the file list *and* that every
  importer's directory is `lib/llm-client`.
- **Its own kill switch and its own budget.** `ICD10_SEARCH_ENABLED` (default `false`) and
  `EMBEDDINGS_*` token budgets are separate from `AI_ENABLED` and `AI_*`. A burst of code searches
  can never exhaust the complaint-parse budget, and either surface can be turned off alone.
- **Its own circuit breaker**, so a chat-model outage cannot take code search down, or the reverse.
- **The dependency edge stays one-way and gets stricter.** The sub-module injects nothing from any
  app module — not specialties, not audit. **`records` does not call it:** the result is advisory
  and the assigned doctor types `diagnosis_code` by hand (CLAUDE.md §13.14). There is **no foreign
  key** between `medical_records` and `icd10_codes`.
- **`/api/health` still never probes the provider.**
- **No new query data at rest.** There is no search-log table; a doctor's query is as clinically
  identifying as a complaint, so [ADR 0011](./0011-no-raw-complaint-text-at-rest.md) extends to it.

## Consequences

- ➕ One repo, one deploy, one migration path. The retrieval concerns — chunking, embedding,
  quantization, ANN indexing, cache keying by model+dimensions — get built and tested rather than
  the platform plumbing around them.
- ➕ The search is a single indexed query in the same database, with no service hop on a path a
  doctor waits on mid-consultation.
- ➖ **Care's database grows by ~848 MB** for data that is neither Care's nor clinical — the single
  largest cost of the decision. **Measured after the real load** (533 MB heap+TOAST, 292 MB HNSW,
  315 MB all indexes); an earlier projection of ~520 MiB counted the vectors and index but not the
  `chunk_text`, descriptions and text arrays sitting beside them, and was ~63% low. `halfvec` over
  `vector` still halves the vector component (301 MB rather than 603 MB), and the partial index
  (billable rows only) still saves ~150 MB.
- ➖ **Care's blast radius grows again**, and this is the second time. A Tier-1 service now carries a
  vector extension, a per-token cost profile and a third-party availability dependency across *two*
  surfaces. The mitigations above are load-bearing, not decoration.
- ➖ **A new runtime dependency on the pgvector image.** `postgres:16` no longer works;
  `docker-compose.yml` and CI both move to `pgvector/pgvector:pg16`, and a deployment that misses
  this fails at `CREATE EXTENSION vector` — loudly, before any table exists.
- ➖ **One new library**, `fast-xml-parser`, for the ingest script (CLAUDE.md §2 deviation). Narrow
  justification: the CDC sources are 9.7 MB of arbitrarily nested XML, the library is
  zero-dependency, and it is confined to the ingest path.
- ➖ **ADR 0010's stated trigger has now fired once without being acted on.** The honest reading is
  that the extraction bar has moved, and each deferral makes the next one easier. Recorded here
  precisely so that is visible rather than forgotten.

## The extraction path (unchanged, plus one step)

ADR 0010's four steps still hold. Phase 2b adds a fifth, and it is the easy one — the catalog is
public data with no Care rows in it:

5. Move `icd10_codes` (or simply **re-run `npm run ingest:icd10`** against the new service's
   database — the table is fully reconstructible from the CDC release in ~13 minutes for ~$0.28),
   move `src/app/ai/icd10/**` and `scripts/ingest-icd10.ts`, and drop the `vector` extension from
   Care.

**The next trigger to actually extract** is a capability that needs Care's *own* data in the vector
store — help RAG over `help_articles`, or pre-consult summarization — because that is the point at
which the AI service would need a live, privileged read path into Care's records rather than a
static public file. Tool calling with real state changes remains the other trigger.

## Alternatives considered

- **Build the separate AI service now (ADR 0010's stated trigger).** Correct destination; the
  argument for waiting is that this particular capability carries no Care data and no state change,
  so it exercises none of the reasons the boundary exists. Deferred, not rejected — with the
  sharpened trigger above.
- **`vector(1536)` instead of `halfvec(1536)`.** Rejected: ~2× the storage of the largest table in
  the database for a quantization error far below the score gaps that separate ICD-10 candidates.
- **A managed vector database (Pinecone/Qdrant/pgvector-as-a-service).** Rejected for a static 98k-row
  public catalog: it adds a second datastore, a second failure domain and a second bill to replace
  one Postgres index, and it would have to be provisioned before the feature could be tested at all.
- **Index all 98,186 rows rather than the 74,719 billable ones.** Rejected: ~+150 MiB to accelerate
  `includeHeaders=true`, which is off by default; that path takes an exact scan instead.
- **Keyword search (`pg_trgm`/full-text) with no embeddings.** Rejected as the primary mechanism —
  it cannot bridge "heart attack" to "myocardial infarction", which is the entire problem. It stays
  a live option as a *hybrid arm* if the eval set in [ADR 0014](./0014-icd10-cm-source-and-lay-term-gap.md)
  shows the embedding model missing rare proper nouns and misspellings.
