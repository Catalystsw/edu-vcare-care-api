import type {DependencyContainer} from 'tsyringe';
import {AiController} from './controller/ai.controller';
import {AiService} from './service/ai.service';
import {AiSpendGuardService} from './service/ai-spend-guard.service';
import {AI_CONTROLLER, AI_SERVICE, AI_SPEND_GUARD} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6). The central container reconciler calls this
// once at boot with the shared DI container.
//
// PRECONDITIONS (boot order):
//   • TOKENS.Logger and TOKENS.LlmClient (lib infrastructure) must already be registered;
//   • TOKENS.AuditService must already be registered — AiService composes audit into its transaction;
//   • registerSpecialties must have run — AiService injects SpecialtiesService for the slug
//     allow-list and the prompt catalog (through the SERVICE, never the repository — CLAUDE.md §3).
//
// This module binds ONLY what it owns and rebinds nothing. NOTHING ELSE MAY INJECT AI_SERVICE
// (ai spec §13.3): the dependency edge is one-way, so no Care core path — discovery, booking,
// schedules, records, patients, admin, help, internal — can acquire a dependency on the LLM. An
// architectural test enforces it.
export function registerAi(container: DependencyContainer): void {
  container.registerSingleton<AiSpendGuardService>(AI_SPEND_GUARD, AiSpendGuardService);
  container.registerSingleton<AiService>(AI_SERVICE, AiService);
  container.registerSingleton<AiController>(AI_CONTROLLER, AiController);
}
