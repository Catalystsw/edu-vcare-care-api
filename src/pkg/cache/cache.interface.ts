// Framework-free cache contract. `pkg` is app-agnostic (CLAUDE.md §3) — no
// imports from lib/app, no env, no singletons.
export interface ICacheProvider {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<number>;
}
