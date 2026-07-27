---
title: "ADR 0009: Doctor-supplied meeting link (no video-provider integration)"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, consultations, video, scope]
related: [consultations-lifecycle, data-model, api]
---

# ADR 0009 — Doctor-supplied meeting link (no video-provider integration)

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
Earlier docs assumed a third-party video provider that would auto-issue a `room_id` per consultation
within the session window, implying a provider integration (SDK, room lifecycle, webhooks). For the MVP
that integration is unnecessary complexity: doctors already have their own conferencing tools.

## Decision
Care integrates **no video provider**. The **assigned doctor manually supplies a meeting link** for a
consultation, and Care simply stores and gates access to it:
- `consultations.room_id VARCHAR(120)` is replaced by **`meeting_url TEXT NULL`** — a doctor-pasted URL.
- The doctor sets/updates it via **`PATCH /consultations/:id/meeting-link`** (assigned doctor only),
  expected when confirming the appointment ahead of the session.
- **`PATCH /consultations/:id/join`** surfaces the `meeting_url` to participants **only within the
  session window** (unchanged access-gating; the link itself is opaque to Care).
- The "video provider (external)" node is dropped from the platform landscape — Care has no runtime
  dependency on a conferencing vendor.

## Consequences
- ➕ No video-provider SDK, room lifecycle, or webhook surface to build or operate in the MVP.
- ➕ Doctors use whatever conferencing tool they already have; Care stays a scheduling/records service.
- ➖ No server-side control over the meeting (no recording, waiting-room, or provider-side auth) — the
  link is only as good as the doctor's tool; Care cannot verify it resolves.
- ➖ If Care later wants managed rooms/recording, that is a new integration (a future ADR superseding this).

## Alternatives considered
- **Integrate a video provider (auto-issued rooms):** managed rooms + recording, but a provider SDK,
  room lifecycle, and webhooks Care does not need for MVP. Deferred.
- **Care-generated links via a provider API at booking:** still couples Care to a vendor. Rejected for MVP.
