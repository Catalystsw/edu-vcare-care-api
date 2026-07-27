---
title: "ADR 0006: File storage via presigned object-storage URLs"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, storage, files, security, contract]
related: [medical-records, security-and-privacy, api]
---

# ADR 0006 — File storage via presigned object-storage URLs

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
`verification_documents.file_url` and `record_attachments.file_url` are described as storage **keys**
served later as **signed, expiring URLs**, but the contract modeled **no endpoint** to upload a file or
to mint a download URL — the mechanism was implied but uncontracted. These are **sensitive clinical /
credential files**; the pattern must keep raw storage URLs out of responses and logs and keep large
blobs off the app tier.

## Decision
Use **presigned object-storage (S3) URLs, direct client ↔ storage**:
- **Upload:** client calls a Care endpoint to mint a short-lived **presigned PUT** URL + object key
  (`POST /doctors/me/documents/upload-url`, `POST /records/:id/attachments/upload-url`); the client
  uploads bytes **directly to S3**; then the existing create endpoint records the **key**.
- **Download:** the create/read responses expose a short-lived **presigned GET** (`signedUrl`), or a
  `GET .../download` that 302-redirects to one. URLs expire; only owner / assigned-doctor may obtain one;
  every clinical-file access is audited.
- The bucket is **private + encrypted**; Care stores only the key; raw storage URLs never leave the
  service or appear in logs.

## Consequences
- ➕ Clinical/credential blobs never transit Care's app tier — cheaper, more scalable, smaller attack
  surface.
- ➕ Access is time-boxed and authorized per request; consistent with the signed-expiring-URL security rule.
- ➕ Closes the contract gap: upload + download are now first-class endpoints.
- ➖ Two-step upload (mint URL → PUT → record key) is more client work than a single multipart POST.
- ➖ Care must handle orphaned keys (upload URL minted, create never called) — a storage lifecycle sweep.

## Alternatives considered
- **Care-proxied multipart upload** — simpler client, but every clinical file transits the app tier
  (memory/bandwidth pressure, bigger attack surface for large attachments). Rejected at this scale.
- **Public bucket + obscure keys** — no app load, but no real access control on the blob. Rejected outright
  for clinical data.
