---
title: "ICD-10 module — Brainstorm brief (Phase 2b)"
owner: care-team
service: care-service
module: icd10
status: approved
diataxis: explanation
last_verified: 2026-07-31
tags: [module, icd10, embeddings, brainstorm, phase-2b]
related: [spec, tasks, ../adr/0013-vector-store-inside-care, ../adr/0014-icd10-cm-source-and-lay-term-gap]
---

# ICD-10 — Brainstorm brief (Phase 2b)

The options weighed and settled before the spec. Tracking issue **#25**.

## The ask

Embeddings + semantic similarity search over ICD-10 codes, with proper ingestion and chunking,
stored in pgvector, retrieved by cosine similarity. **No LLM at request time, no RAG answering, no
tool calling.** Plus a one-time ingestion script sourcing the codes from the internet.

## 1. Where it lives — *settled: inside Care*

| Option | Verdict |
|---|---|
| **Extend the `ai` module inside Care** | **Chosen** — one repo/deploy/migration; reuses the breaker, guard and kill-switch patterns |
| Extract to a new AI & Retrieval service | Correct destination, deferred — [ADR 0013](../adr/0013-vector-store-inside-care.md) |
| A separate top-level `icd10` module | Rejected — same blast radius, extra wiring, no boundary gained |

This was the sharpest decision of the session, because **ADR 0010 explicitly named "a vector store
(ICD-10, help RAG)" as the trigger to extract**. The argument for staying: this capability carries
no Care data and no state change, so it exercises none of the reasons the boundary exists. ADR 0013
records the deviation and sharpens the next trigger — a capability needing Care's *own* data in the
vector store.

## 2. Scope — *settled: search endpoint only*

| Option | Verdict |
|---|---|
| **One doctor-facing search endpoint + ingest script** | **Chosen** — smallest honest slice |
| Also suggest codes on the record draft | Rejected — creates a `records → ai` edge, breaking ADR 0010's binding "nothing depends on ai" rule |
| A generic `ai_embeddings` substrate with ICD-10 as corpus #1 | Rejected as premature — pays off only if help RAG actually follows |

## 3. Model and dimensions — *settled: 3-large @ 1536, stored as halfvec*

| Option | Cost | Verdict |
|---|---|---|
| **`text-embedding-3-large` truncated to 1536** | ~$0.68 | **Chosen** — beats 3-small at identical storage and index type |
| `text-embedding-3-small` @ 1536 | ~$0.10 | Rejected — clinical synonymy is exactly the hard case; the $0.58 saved is not the constraint |
| `3-large` @ full 3072 | ~$0.68 | Rejected — exceeds pgvector's 2000-dim `vector` HNSW ceiling and doubles storage |

Storage was then halved again by choosing **`halfvec(1536)`** over `vector(1536)`: ~288 MiB instead
of ~575 MiB, for quantization error far below the score gaps that separate candidates.

## 4. Chunking — *settled: derive what exists, omit the rest*

The proposed template included `Common terms: heart attack, …`. Measuring the source first changed
the design: **"heart attack" appears 0 times in the CDC alphabetic index and 0 times in the order
file.** Coverage is 14% for `inclusionTerm` and 21% for index trails.

| Option | Verdict |
|---|---|
| **Derive what exists, omit empty lines** | **Chosen** — deterministic, no licence, no fabrication |
| A curated lay-term lexicon | **Deferred, not rejected** — the first remedy if the eval set shows poor lay recall |
| One-time offline LLM synonym generation | Rejected — fabricates clinical terminology at 98k scale with no review path |
| NLM MeSH entry-term crosswalk | Rejected for now — highest ceiling, but the crosswalk is itself a project |

Two further refinements came out of running the parsers against the real files: the CDC's own
section `<desc>` already carries the range (so appending it doubled it), and **52% of codes have no
tabular node of their own** — almost the entire injury chapter — which drove the ancestor-inheritance
rule that took chapter coverage from 48% to 100%.

## 5. Corpus — *settled: all 98,186, flagged*

Embed everything including the 23,467 non-billable category headers, and default the endpoint to
billable-only. Headers are useful hits for vague phrasing but must never look assignable. Only the
billable subset gets the HNSW index (~150 MiB saved); `includeHeaders=true` takes an exact scan.

## 6. Retrieval — *settled: exact-code short-circuit + cosine*

| Option | Verdict |
|---|---|
| **Exact-code short-circuit, then cosine kNN** | **Chosen** — a bare code is a lexical question; embedding it spends tokens to answer it badly |
| Full hybrid (+ `pg_trgm` fused by RRF) | Deferred — a live option if the eval set shows misses on rare proper nouns and misspellings |
| Pure cosine for everything | Rejected — spends tokens on lookups that need none and ranks exact codes unreliably |

## 7. Guards — *settled: separate from complaint parsing*

Own kill switch (`ICD10_SEARCH_ENABLED`), own token budgets, own circuit breaker. Sharing them would
let a burst of code searches take down an unrelated patient-facing feature, and would prevent
turning one surface off without the other.

## 8. Ingestion — *settled: download + sync embed, resumable*

Pinned CDC URLs, checksum-verified, disk-cached; `chunk_sha256` makes a re-run skip unchanged rows,
so the yearly refresh costs cents rather than a rebuild. The Batch API (50% off, 24h window) was
rejected as extra machinery for a job that runs about once a year.

## Known limitation carried into the spec

Whether "heart attack" → `I21.9` actually works is an **open empirical question**. It rests entirely
on the embedding model's own knowledge, and is measured — not assumed — by the eval set.
