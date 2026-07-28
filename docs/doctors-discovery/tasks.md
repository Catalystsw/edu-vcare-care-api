---
title: "doctors-discovery — Tasks"
owner: care-team
service: care-service
module: doctors-discovery
status: in-progress
last_verified: 2026-07-29
tags: [module, doctors, discovery, tasks]
related:
  - ./spec.md
  - ../../contracts/openapi.yaml
---

# doctors-discovery — Tasks

_Source: docs/doctors-discovery/spec.md • Updated: 2026-07-29_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks
- [x] (migration) partial keyset indexes for eligibility-gated sort (`20260728004000_add_discovery_indexes`)
- [x] (enums) — none owned (active-booking states read via ConsultationsService)
- [x] (errors) DoctorNotFound, ConsultationTypeNotFound, InvalidSlotWindow, InvalidSortField
- [x] (types) module type aliases (search filters, keyset, slot inputs)
- [x] (request-dto) DoctorSearchQueryDto, SlotQueryDto
- [x] (response-dto) DoctorPublicDto/DoctorPublicResponseDto, SlotDto/SlotListResponseDto
- [x] (slot-window) pure DST-safe tz + compute helpers (never-store-slots)
- [x] (repository) doctor-search.repository (eligibility SQL, filters, keyset, batched specialties)
- [x] (service) DoctorsDiscoveryService (search/detail/slots)
- [x] (controller) DoctorsDiscoveryController
- [x] (tokens) module DI tokens
- [x] (register) registerDoctorsDiscovery(container)
- [x] (routes) doctorsDiscoveryRoutes (public; rate-limiter noted as absent)
- [ ] (mount) DEFERRED-WIRING — parent mounts router + calls register fn (see WIRING MANIFEST)
- [x] (tests) unit — eligibility, hydration degrade, slot computation
- [ ] (integration) search survives Identity outage (handed to /write-tests + real DB)
- [ ] (manual-qa) CURL smoke ← /manual-qa
</content>
