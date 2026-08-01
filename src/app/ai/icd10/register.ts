import type {DependencyContainer} from 'tsyringe';
import {Icd10Controller} from './controller/icd10.controller';
import {Icd10AskService} from './service/icd10-ask.service';
import {Icd10SearchService} from './service/icd10-search.service';
import {Icd10SpendGuardService} from './service/icd10-spend-guard.service';
import {ICD10_ASK_SERVICE, ICD10_CONTROLLER, ICD10_SEARCH_SERVICE, ICD10_SPEND_GUARD} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6), called once at boot by the central container.
//
// PRECONDITIONS (boot order):
//   • TOKENS.Logger, TOKENS.EmbeddingsClient and TOKENS.LlmClient (lib infrastructure) must
//     already be registered.
//
// It injects NOTHING from another app module — not specialties, not records, not audit. ICD-10
// search reads one reference table and one provider, so the sub-module's only edges point at `lib`.
// That is a stronger position than the `ai` parent module, which at least reaches specialties.
//
// NOTHING ELSE MAY INJECT THESE TOKENS (ADR 0010's one-way edge, carried forward by ADR 0013). In
// particular `records` must not call ICD-10 search: a code suggestion is advisory and the assigned
// doctor sets `diagnosis_code` by hand (CLAUDE.md §13.14), so no clinical write path may acquire a
// dependency on a third-party provider. The architectural test enforces it.
export function registerIcd10(container: DependencyContainer): void {
  container.registerSingleton<Icd10SpendGuardService>(ICD10_SPEND_GUARD, Icd10SpendGuardService);
  container.registerSingleton<Icd10SearchService>(ICD10_SEARCH_SERVICE, Icd10SearchService);
  // MUST follow the search service: the ask service composes it for retrieval rather than
  // re-querying, so there is one retrieval implementation and one set of guards.
  container.registerSingleton<Icd10AskService>(ICD10_ASK_SERVICE, Icd10AskService);
  container.registerSingleton<Icd10Controller>(ICD10_CONTROLLER, Icd10Controller);
}
