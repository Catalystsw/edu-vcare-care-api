---
title: "ADR 0014: ICD-10-CM (CDC) as the code source, and the measured lay-term gap"
owner: care-team
service: care-service
status: accepted
date: 2026-07-31
diataxis: explanation
last_verified: 2026-07-31
tags: [adr, decision, icd10, licensing, embeddings, chunking, limitation, phase-2b]
related: [0013-vector-store-inside-care, ../icd10/spec, ../icd10/manual-qa]
---

# ADR 0014 — ICD-10-CM (CDC) as the code source, and the measured lay-term gap

- **Status:** Accepted • **Date:** 2026-07-31 • **Deciders:** care-team + the user (project owner)

## Context

Phase 2b needs a diagnosis-code corpus to embed. Two distinct questions had to be settled: **which
code system**, and **what text represents each code**.

### Which code system

| Option | Codes | Licence | Verdict |
|---|---|---|---|
| **ICD-10-CM** (US clinical modification, CDC/NCHS) | 98,186 tabular entries / 74,719 billable | **Public domain** (US government work), free bulk download | **Chosen** |
| WHO ICD-10 | ~14,000 | Licensed; redistribution and derivative works restricted | Rejected |
| WHO ICD-11 | ~17,000 | Licensed (CC BY-ND for some artefacts); low adoption in billing | Rejected |
| SNOMED CT | ~350,000 | Member-country / affiliate licence required | Rejected |

ICD-10-CM is the only option that is freely redistributable, downloadable in bulk, granular enough
to be a real coding aid, and already what `medical_records.diagnosis_code` was documented to hold.

Pinned to **FY2026**, from two archives:
`icd10cm-Code Descriptions-2026.zip` (the authoritative fixed-width order file) and
`icd10cm-table and index-2026.zip` (the tabular hierarchy and the alphabetic index).

### What text represents each code

The proposed chunk template included a `Common terms:` line — `heart attack, acute heart attack,
myocardial infarction` for `I21.9`. Before building it, the source files were measured directly:

| Signal | Coverage in the FY2026 release |
|---|---|
| `"heart attack"` in the 9.7 MB alphabetic index | **0 occurrences** |
| `"heart attack"` in the fixed-width order file | **0 occurrences** |
| `"heart attack"` in the 9.7 MB tabular XML | **1 occurrence** |
| `inclusionTerm` (clinical synonyms) | 6,806 of 46,881 `<diag>` nodes (**14%**) |
| Alphabetic-index reverse map | 20,289 of 98,186 codes (**21%**) |

`I21.9`'s actual index phrasing is `Infarct, infarction, myocardium, myocardial`. **The published
source is written in clinical register throughout and never supplies lay language.**

## Decision

1. **Use ICD-10-CM FY2026 from the CDC**, pinned by URL and verified by checksum. A floating "latest"
   URL would let the catalog change underneath a vector index built from the previous year.
2. **Chunk only clinical text**: the description followed by its published `inclusionTerm` synonyms
   and alphabetic-index trails. Code, chapter, section, parent category and billability are stored as
   **columns** and returned by the API, but are **not embedded** — measured, see the amendment below.
3. **Do not synthesize lay synonyms.** The lay → clinical bridge rests on
   `text-embedding-3-large`'s own knowledge — which is a large part of why the larger model was
   chosen over `3-small` despite the 6.5× price.
4. **State the limitation rather than assume it away**, and measure it with a fixed lay-phrase eval
   set (`heart attack`→I21.9, `high blood pressure`→I10, `sugar disease`→E11.9, …) run against the
   real API and recorded in `docs/icd10/manual-qa.md`.

## Amendment (2026-07-31, same day) — the labelled chunk format was measured and rejected

Decision 2 originally embedded a labelled block (`Code: … / Diagnosis: … / Chapter: … / Section: … /
Parent category: … / Billable: …`). Run against the real API, that format returned all-cardiac
results for `heart attack` but ranked **I21.9 seventh**, with all 25 scores inside a 0.31–0.36 band.

The cause: those lines are **identical across large families of codes**, so they pull every chunk in
a chapter toward a shared centroid, compressing exactly the score gaps ranking depends on.

Four formats were evaluated against the full billable circulatory chapter (1,427 codes) over 8
lay-phrase queries:

| Format | top-1 | top-5 | MRR |
|---|---|---|---|
| labelled block (original) | 3/8 | 4/8 | 0.490 |
| description only | 2/8 | 5/8 | 0.436 |
| **description + synonyms (adopted)** | 3/8 | **6/8** | **0.507** |
| description + synonyms + section | 3/8 | 5/8 | 0.485 |

`stroke` moved from rank 12 → 1 and `heart attack` from 7 → 3. **It is not a uniform win**: `blood
clot in the lung` regressed from rank 6 → 40. And the eval set's expected codes are **engineering
judgement, not clinical review** — is "heart attack" `I21.9` or `I21.A9`? — so these numbers compare
formats, they do not certify correctness.

**The conclusion that matters: chunk format is a second-order effect.** It was worth fixing, but it
did not turn lay-phrase retrieval into something good. The gap below is still the dominant limitation.

## Consequences

- ➕ No licensing exposure, no attribution obligation, no redistribution limit; the catalog is
  reconstructible from a public URL in ~14 minutes.
- ➕ Ingestion is fully deterministic — same inputs, same 98,186 chunks, same fingerprints.
- ➖ **The headline use case is only partially met, and this is now measured rather than open.**
  `heart attack` reaches rank 3 within its own chapter — the model does relate it to myocardial
  infarction — but it does **not** rank I21.9 first, and absolute scores sit near 0.42. Retrieval is
  useful as a shortlist a doctor scans; it is **not** reliable enough to auto-fill a code, which is
  precisely why the endpoint is advisory and writes nothing.
- ➖ ICD-10-CM is US-specific. A non-US deployment would need a different code system and a licence
  review, which this decision does not cover.
- ➖ Synonym coverage is uneven (14% / 21%), so codes carrying published synonyms have a mild
  ranking advantage over equally-relevant codes that do not.

## Alternatives considered

- **A curated lay-term lexicon** for the few hundred highest-frequency primary-care codes, checked
  into the repo as reviewed JSON. Deterministic and auditable, but real curation effort and it
  silently privileges the curated codes in ranking. **Deferred, not rejected** — this is the first
  remedy if the eval set shows poor lay recall.
- **One-time offline LLM synonym generation**, cached to a committed file. Rejected: it fabricates
  clinical terminology at 98k-code scale with no review path, and a hallucinated synonym would be
  baked permanently into a medical coding index.
- **NLM MeSH entry terms** (public domain, and "Heart Attack" genuinely *is* a MeSH entry term for
  Myocardial Infarction) via an ICD-10 ↔ MeSH crosswalk. Highest quality ceiling; rejected for now
  because the crosswalk is imperfect and is itself a project.
- **Embedding the 60-char short description** alongside the long one. Rejected: it is an
  abbreviation for legacy billing displays (`Sltr-haris Type I physl fx…`) and its truncation is
  noise in vector space. It is stored and returned, but never embedded.
