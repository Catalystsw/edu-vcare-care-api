import type {DependencyContainer} from 'tsyringe';
import {HelpArticleController} from './controller/help-article.controller';
import {HelpArticleService} from './service/help-article.service';
import {HELP_TOKENS} from './tokens';

// Deferred-wiring registration (CLAUDE.md §5.5/§5.6). The parent wiring calls this once at
// boot with the shared DI container — keeping lib/di/container.ts untouched while the repo is
// built in parallel. Registers the module's service + controller as singletons.
export function registerHelp(container: DependencyContainer): void {
  container.registerSingleton<HelpArticleService>(HELP_TOKENS.HelpArticleService, HelpArticleService);
  container.registerSingleton<HelpArticleController>(
    HELP_TOKENS.HelpArticleController,
    HelpArticleController,
  );
}
