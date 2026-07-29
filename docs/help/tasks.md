---
title: Help — Tasks
owner: care-team
service: care-service
module: help
status: in-progress
last_verified: 2026-07-28
tags: [module, help, tasks]
related: [spec, brainstorm]
---

# help — Tasks

_Source: docs/help/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks
- [x] (migration) help_articles table + audience CHECK + partial unique public_id + audience/category, created_at, title partial indexes
- [x] (entity) HelpArticle (id + publicId)
- [x] (enums) Audience { patient, doctor }
- [x] (types) HelpArticleRow, filter/page/patch, HELP_ARTICLE_SORTABLE allow-list
- [x] (errors) HelpArticleNotFoundError
- [x] (request-dto) HelpArticleCreateDto, HelpArticleUpdateDto, HelpArticleQueryDto
- [x] (response-dto) HelpArticleResponseDto (public_id as id)
- [x] (repository) insert / findPublishedByPublicId / findLiveByPublicId / updateByPublicId / softDeleteByPublicId / listPublished; HELP_ARTICLE_COLUMNS, no SELECT *
- [x] (service) HelpArticleService — listPublic/getPublic/create/update/softDelete + UUID guard
- [x] (controller) HelpArticleController — arrow methods, validate → service → DTO
- [x] (tokens) HELP_TOKENS (module-local DI symbols)
- [x] (register) registerHelp(container) — deferred wiring
- [x] (routes) helpRoutes router — public reads + admin writes (auth + idempotency)
- [~] (mount) mounted by parent wiring (deferred — not editing src/routes.ts)
- [x] (tests-unit) service, repository, DTO/sortBy allow-list, auth guard
- [ ] (tests-integration) help.integration.test.ts (runs once wiring lands)
- [ ] (manual-qa) CURL smoke ← /manual-qa

## Wiring manifest (for the parent)
- Register: `registerHelp(container)` from `src/app/help/register.ts`
- Router: `helpRoutes` from `src/app/help/routes.ts` → mount at `/help-articles`
- DI tokens: `HELP_TOKENS` from `src/app/help/tokens.ts` (`HelpArticleService`, `HelpArticleController`)
