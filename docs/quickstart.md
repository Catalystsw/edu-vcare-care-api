---
title: Care Service — Quickstart
owner: care-team
service: care-service
status: stable
diataxis: tutorial
last_verified: 2026-07-23
tags: [tutorial, getting-started]
related: [system-design, scheduling-and-slots, api]
---

# Quickstart (tutorial)

Learning-oriented happy path: run the service, then walk a patient from **discovery → slots →
booking**.

> ⚠️ Docs-first repo: application code is created later by the workflow (`/develop`). Commands and
> requests below marked `(planned)` show the intended shape; the API contract they follow is real —
> [`contracts/openapi.yaml`](../contracts/openapi.yaml).

## 1. Prerequisites
- Node 20+, PostgreSQL 16 (with **`btree_gist`** available), Redis 7.
- A reachable **Identity** service for name hydration and login (search works degraded without it;
  see [integration-and-resilience.md](./architecture/integration-and-resilience.md)).

## 2. Configure & run
```bash
cp .env.example .env     # (planned) DATABASE_URL, REDIS_URL, JWT_PUBLIC_KEY,
                         # SERVICE_CLIENT_ID, SERVICE_CLIENT_SECRET, IDENTITY_BASE_URL, file-signing keys
npm install              # (planned)
npm run migrate          # (planned) creates tables + CREATE EXTENSION btree_gist + the overlap exclusion constraint
npm run dev              # (planned) starts on PORT
```
Sanity check: `curl http://localhost:$PORT/api/health` → `200 {"status":"ok"}` once Postgres + Redis
are up.

## 3. Authenticate
You act as a patient with a **user JWT** issued by Identity (Care validates it locally against the
shared public key — Care never logs you in). Booking additionally requires a **verified email**
(`status` claim in the JWT). Assume the token is in a cookie set at login; the calls below rely on
`cookieAuth`.

## 4. Discover a doctor
```bash
# search cardiologists who speak English, cheapest first
curl "http://localhost:$PORT/api/doctors?specialty=cardiology&language=en&sortBy=fee&sortOrder=asc"
```
Expect `200` with `{ success:true, data:[…doctors…], meta:{ nextCursor, hasMore, count } }`. Only
`verified + active + accepting` doctors appear. Note a doctor's `public_id`.

## 5. Get computed slots
```bash
# availability is computed per request (never stored), rendered in your timezone
curl "http://localhost:$PORT/api/doctors/<doctorPublicId>/slots?from=2026-07-24&to=2026-08-07&typeId=<consultationTypePublicId>"
```
Expect `200` with slots sliced to the **consultation type's duration**, no past times, within the
**60-day** horizon. See [scheduling-and-slots.md](./architecture/scheduling-and-slots.md).

## 6. Book (transactional + idempotent)
```bash
curl -X POST "http://localhost:$PORT/api/consultations" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 11111111-1111-1111-1111-111111111111" \
  -d '{
        "doctorId": "<doctorPublicId>",
        "typeId": "<consultationTypePublicId>",
        "startsAt": "2026-07-24T13:00:00Z",
        "complaintText": "Chest tightness after exercise"
      }'
```
Expect `201` + the created consultation (`status: "booked"`). **Retry the exact same request** (same
`Idempotency-Key`) — you get the **same** consultation back, not a second one. If someone else grabs
the same window first, you get **`409 SlotUnavailable`** (the DB exclusion constraint, not an app
check).

## Next
- Full endpoint reference → [architecture/api.md](./architecture/api.md) +
  [contracts/openapi.yaml](../contracts/openapi.yaml)
- Why slots aren't stored → [ADR 0001](./adr/0001-slots-computed-not-stored.md)
- Why double-booking is impossible → [ADR 0002](./adr/0002-overlap-exclusion-constraint.md)
