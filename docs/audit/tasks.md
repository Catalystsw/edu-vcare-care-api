---
title: Audit — Tasks
owner: care-team
service: care-service
module: audit
status: done
last_verified: 2026-07-28
tags: [module, audit, tasks, us1]
related: [spec, brainstorm, manual-qa]
---

# audit — Tasks

_Source: docs/audit/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) audit_logs table + 3 indexes (append-only: no updated_at/deleted_at, no FKs)
- [x] (entity) AuditLog
- [x] (enums) AuditAction, AuditEntityType
- [x] (types) AuditEntry, AuditMetadata, AuditLogFilter, AuditLogRow, Page
- [x] (errors) AuditWriteFailedError
- [x] (request-dto) AuditLogQueryDto
- [x] (response-dto) AuditLogResponseDto
- [x] (repository) insertAuditLog / queryAuditLogs (conn-composable, no SELECT *)
- [x] (service) AuditService.record / list + register in container.ts + token
- [x] (controller) AuditController.list + register in container.ts + token
- [x] (routes) audit routes.ts (authenticate + restrictTo('admin'))
- [x] (mount) mount /audit-logs in src/routes.ts
- [x] (tests-unit) service (record composition/propagation/append-only/metadata), repository (filters index-backed/no SELECT *), admin-only guard — 19 tests, `npm test` 31/31 green
- [x] (tests-integration) audit.integration.test.ts (admin lists seeded row; composite filter; non-admin 403; anon 401) — needs live PG/Redis (CI)
- [x] (as-built) fill spec §9 As-built
</content>
