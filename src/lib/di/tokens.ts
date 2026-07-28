// DI tokens (CLAUDE.md §8). Symbols avoid string collisions; names are
// UPPER-ish PascalCase matching the injected type.
export const TOKENS = {
  // Infrastructure / cross-cutting
  Logger: Symbol.for('Logger'),
  CacheProvider: Symbol.for('CacheProvider'),
  IdentityClient: Symbol.for('IdentityClient'),
  // Module services + controllers are registered here as modules are added.
  // audit
  AuditService: Symbol.for('AuditService'),
  AuditController: Symbol.for('AuditController'),
} as const;
