// DI tokens (CLAUDE.md §8). Symbols avoid string collisions; names are
// UPPER-ish PascalCase matching the injected type.
export const TOKENS = {
  // Infrastructure / cross-cutting
  Logger: Symbol.for('Logger'),
  CacheProvider: Symbol.for('CacheProvider'),
  IdentityClient: Symbol.for('IdentityClient'),
  // The OpenAI provider seam (lib/llm-client) — lib-level infrastructure, exactly like
  // IdentityClient. Only src/app/ai/** and lib/di/container.ts may reference it (ai spec §13.3).
  LlmClient: Symbol.for('LlmClient'),
  // The OpenAI EMBEDDINGS seam (lib/llm-client/embeddings.ts) — Phase-2b, ADR 0013. A separate
  // token from LlmClient because it is a separate class with its own breaker and its own kill
  // switch: a chat-model outage must not take ICD-10 search down, or the reverse. Only
  // src/app/ai/icd10/**, lib/di/container.ts and scripts/ingest-icd10.ts may reference it.
  EmbeddingsClient: Symbol.for('EmbeddingsClient'),
  // Module services + controllers are registered here as modules are added.
  // audit
  AuditService: Symbol.for('AuditService'),
  AuditController: Symbol.for('AuditController'),
} as const;
