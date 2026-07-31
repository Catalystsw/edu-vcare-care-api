---
title: "ICD-10 module — Ingestion walkthrough: one code, step by step"
owner: care-team
service: care-service
module: icd10
status: stable
diataxis: explanation
last_verified: 2026-07-31
tags: [module, icd10, ingestion, chunking, embeddings, walkthrough, phase-2b]
related: [spec, tasks, manual-qa, ../adr/0014-icd10-cm-source-and-lay-term-gap]
---

# How one ICD-10 code travels through the pipeline

This shows exactly what happens to a code, step by step. Every value here is copied from the real
CDC files and the real database. Nothing is made up.

We follow two codes, because they behave differently:

- **`I21.9`** (heart attack) — has extra info: synonyms and index entries.
- **`S52.521A`** (broken wrist) — has none of that. It is one of the 76,077 codes (77.5%) with no
  synonyms at all.

**The short answer to "what gets embedded?"** Just the description and any synonyms. Nothing else.
Jump to [Step 3](#step-3--build-the-chunk-this-is-what-gets-embedded) if that is all you need.

---

## Step 1 — The three files

Think of a medical coding book. We download three parts of it.

| File | What it is | What it gives us |
|---|---|---|
| **`icd10cm-order-2026.txt`** | the plain code list | every code + its name. All 98,186. |
| **`icd10cm-tabular-2026.xml`** | the book's chapters | which chapter a code sits in, and "also called" names |
| **`icd10cm-index-2026.xml`** | the index at the back | other words people use to look it up |

**The text file is the master list.** It has every code, so we start there.

**The two XML files only add detail** to codes we already have. They can never add a new code. (The
tabular XML only contains ~46,881 codes — if we used it as the master list we would lose half of
ICD-10.)

For `I21.9`, each file adds one thing:

| From | We learn |
|---|---|
| text file | `I21.9` = "Acute myocardial infarction, unspecified", and a doctor can use it |
| tabular XML | it lives in the heart chapter, and is also called "Myocardial infarction (acute) NOS" |
| index XML | people look it up as "Infarct, infarction, myocardium" |

---

## Step 2 — Read the files

### 2a. The text file

Here is the real line for `I21.9`:

```
11626 I219    1 Acute myocardial infarction, unspecified                     Acute myocardial infarction, unspecified
```

It looks like it has spaces between fields, but it does not. Each field sits at a **fixed position**:

| Position | Field | Value |
|---|---|---|
| 0–5 | row number | `11626` |
| 6–13 | code (no dot) | `I219` |
| 14 | can a doctor use it? | `1` = yes |
| 16–76 | short name | `Acute myocardial infarction, unspecified` |
| 77+ | full name | `Acute myocardial infarction, unspecified` |

**Why this matters:** the descriptions themselves contain spaces. If we split the line on spaces, we
would break about 1 line in every 5 — and the broken result would still *look* fine. So we cut by
position instead.

The short name is capped at 60 characters, so long ones get chopped. `S52.521A`'s short name is
`Torus fracture of lower end of right radius, init`. That is why we keep the short name for display
but **never use it for the AI part**.

### 2b. The tabular XML — chapter, section, and synonyms

```xml
<chapter>
  <name>9</name><desc>Diseases of the circulatory system (I00-I99)</desc>
  <section id="I20-I25">
    <desc>Ischemic heart diseases (I20-I25)</desc>
    <diag>
      <name>I21</name><desc>Acute myocardial infarction</desc>
      <diag>
        <name>I21.9</name>
        <desc>Acute myocardial infarction, unspecified</desc>
        <inclusionTerm>
          <note>Myocardial infarction (acute) NOS</note>
        </inclusionTerm>
      </diag>
    </diag>
  </section>
</chapter>
```

Codes are nested inside each other. A child code belongs to the same chapter and section as its
parent, so we carry that information down as we read.

We only take the `inclusionTerm` notes. These are other names for the same thing.

We **skip** the `excludes` notes on purpose. Those say what a code is *not*. If we included them, a
code that says "this is NOT a heart attack" would start matching searches for "heart attack" — the
opposite of what we want.

**`S52.521A` is not in this XML file at all.** This happens to 51,305 codes (52%), mostly injuries.
Step 2d explains how we handle that.

### 2c. The index XML — other ways people write it

```xml
<mainTerm>
  <title>Infarct, infarction</title>
  <term level="1">
    <title>myocardium, myocardial<nemod>(acute) …</nemod></title>
    <code>I21.9</code>
    <term level="2">
      <title>type 1</title>
      <code>I21.9</code>
    </term>
  </term>
</mainTerm>
```

This is the back-of-the-book index. You read it top to bottom: *Infarct → myocardium → type 1*. The
code sits at the bottom, but the meaning is the whole path. So we join the path together:

```
Infarct, infarction, myocardium, myocardial
Infarct, infarction, myocardium, myocardial, type 1
```

Only **20,289 of 98,186 codes (21%)** appear in this index. `S52.521A` does not.

### 2d. Fill in the gaps

`S52.521A` has no entry in the tabular XML. So we look at shorter and shorter versions of the code
until we find one that does exist:

```
S52.521A → S52.521 → S52.52 → S52.5 → S52  ← found it
```

Then we copy the chapter and section from there. This is safe: a code always sits in the same
chapter as its parent. This fix took chapter coverage from **48% to 100%**.

We do **not** copy synonyms this way. A synonym belongs to one exact code. Copying a parent's
synonym down to a child would be saying something untrue.

Here is what we end up with:

| Field | `I21.9` | `S52.521A` |
|---|---|---|
| description | Acute myocardial infarction, unspecified | Torus fracture of lower end of right radius, initial encounter for closed fracture |
| chapter | Diseases of the circulatory system | Injury, poisoning… *(copied from S52)* |
| section | Ischemic heart diseases | Injuries to the elbow and forearm *(copied)* |
| parent | `I21` | `S52.521` |
| synonyms | 1 | none |
| index entries | 2 | none |

---

## Step 3 — Build the chunk (this is what gets embedded)

This is the important part. Here is the exact text we send to the AI, straight from the database:

**`I21.9`:**
```
Acute myocardial infarction, unspecified. Myocardial infarction (acute) NOS. Infarct, infarction, myocardium, myocardial. Infarct, infarction, myocardium, myocardial, type 1
```

**`S52.521A`:**
```
Torus fracture of lower end of right radius, initial encounter for closed fracture
```

That is all of it. We do **not** include:

- the code itself (`I21.9`)
- the chapter or section
- the parent code
- whether it is billable
- the shortened name
- any labels like `Code:` or `Diagnosis:`

**Why we removed all that.** The first version did include it, formatted like a form:

```
Code: I21.9
Diagnosis: Acute myocardial infarction, unspecified
Chapter: Diseases of the circulatory system (I00-I99)
...
```

The problem: every heart code has the *same* chapter line, the *same* section line, the *same*
`Billable: yes` line. So all heart codes started looking alike to the AI. Their scores bunched up
into a tiny range, and wrong codes beat right ones. When we searched "heart attack", the correct code
came **7th**.

We tested four different formats. Removing the extra lines was clearly better — "stroke" went from
**12th place to 1st**. Full numbers are in [spec §3.2](./spec.md).

We did not lose the extra information. It still lives in normal database columns, still comes back in
the API response, and still powers the filters. It just does not belong inside the AI part.

**Real numbers for all 98,186 chunks:**

| | |
|---|---|
| Average length | **98 characters** (about 20 words' worth) |
| Shortest | 4 characters |
| Longest | 1,308 characters |
| Chunks that are *just* the description | **76,077 (77.5%)** |

That last row is why we leave out empty lines instead of printing blank ones. If 4 out of 5 codes had
an empty `Synonyms:` line, that identical empty line would just add noise.

### The fingerprint

We take a fingerprint (a SHA-256 hash) of the chunk text:

```
I21.9    → dce82ed9068107d6cfcb563ee3fceb348719c564af442b7b70a0ca5712318d03
S52.521A → d7eebd4b4685235c1de104b6669b2ee71599420c1a21bcc5564e7cec9e2d2d2c
```

This is how re-running stays cheap. If the fingerprint has not changed, the code's text has not
changed, so we skip it and keep the old result. Next year's update costs cents instead of a full
rebuild.

---

## Step 4 — Save the rows

We save all 98,186 rows first, with the text and fingerprint but **no AI result yet**.

If a row already exists and its fingerprint is the same, we keep its old AI result. If the
fingerprint changed, we clear it so it gets redone.

---

## Step 5 — Send to the AI

We read back the rows that still have no result, 256 at a time, and send them off:

```
POST /v1/embeddings
  model:      text-embedding-3-large
  dimensions: 1536
  input:      [ 256 chunk texts ]
```

We do this in id order, so if the job crashes it picks up where it left off instead of starting over.

The AI sends back a list of 1,536 numbers per chunk. These numbers are what let us find codes by
meaning instead of by exact wording:

```
I21.9 → [0.0020980835, 0.10424805, -0.015975952, 0.023010254, … ]   (1,536 numbers)
```

**One thing we are careful about:** the AI can return results out of order. It labels each one with
its position number, and we re-sort by that label before saving. If we trusted the order it arrived
in, we could attach the wrong numbers to the wrong code — and nothing would look broken.

Real cost for all 98,186 codes: **about 2.1 million tokens, roughly $0.28**, in about 13 minutes.

---

## Step 6 — Clean up and rebuild the search index

We delete codes left over from an older year. Then, importantly:

```sql
REINDEX INDEX idx_icd10_codes_embedding_billable;   -- takes ~50 seconds
```

**Do not skip this.** It was the worst bug we hit.

The search index gets created when the table is still empty, and then we write 98,000 rows into it.
That leaves the index in a bad state — and it does not look bad. The database still reported that it
was using the index normally. But the results were nearly random:

| | Top result for "type 2 diabetes without complications" |
|---|---|
| Using the index | `S91.156S` — Open bite of toe (0.347) |
| Checking every row directly | `E11.9` — Type 2 diabetes without complications (0.773) |

Rebuilding the index fixed it completely. The ingest script now always does this at the end.

---

## Step 7 — What happens when a doctor searches

We do **not** reformat the doctor's words to match our chunks. We send their text as-is:

```
"heart attack"  →  [1,536 numbers]  →  find the closest codes
```

If we added labels like `Diagnosis:` to the search text, we would be adding words the doctor never
typed, which pulls every search toward the same place.

We also tell the database to search a bit harder than its default setting. With the default, the best
match for "stroke" was being skipped entirely.

---

## What it takes up on disk

Measured on the real loaded database:

| | |
|---|---|
| Table data | **533 MB** |
| Search index | **292 MB** |
| All indexes | 315 MB |
| **Total** | **848 MB** |

The AI numbers alone are about 301 MB. The rest is the text: descriptions, chunk text, and synonyms.

> **Note:** an early estimate in [ADR 0013](../adr/0013-vector-store-inside-care.md) said "~520 MB".
> The real number is **848 MB** — about 63% higher. That estimate counted the AI numbers and the
> index but forgot the text columns sitting next to them.
