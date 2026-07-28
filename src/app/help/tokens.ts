// Module-local DI tokens (CLAUDE.md §8). Deferred-wiring: this module owns its own
// token namespace and is registered via `registerHelp(container)` (see register.ts),
// keeping lib/di/tokens.ts untouched while the repo is built in parallel.
export const HELP_TOKENS = {
  HelpArticleService: Symbol.for('HelpArticleService'),
  HelpArticleController: Symbol.for('HelpArticleController'),
} as const;
