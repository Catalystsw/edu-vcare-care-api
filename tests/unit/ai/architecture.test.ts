import {readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';

// Unit (architectural — case 31, ai spec §13.3, BINDING): no Care core path may depend on the ai
// module or on the provider seam. This is not stylistic: it is the reason a provider outage, a spend
// cap or a kill switch can never affect discovery, booking, schedules, records or /api/health.
//
// The assertion is a source scan, deliberately scoped to `src/app/**` and `src/lib/**` as §16.1 words
// it, with two named exceptions (the mount and the DI registration). `scripts/purge-ai-inferences.ts`
// is a THIRD legitimate importer of `src/app/ai/**` — §15.2 requires SQL to stay in the repository
// layer, so the retention job must import that repository. It is a cron entry point, not a core
// request path, and is therefore outside the scanned roots by design (docs/ai/tasks.md, note for
// case 31).
const SRC = path.resolve(__dirname, '../../../src');

const ALLOWED_AI_IMPORTERS = new Set([
  path.join(SRC, 'routes.ts'), // the mount
  path.join(SRC, 'lib/di/container.ts'), // the registration
]);

const ALLOWED_LLM_IMPORTERS = new Set([
  path.join(SRC, 'lib/di/container.ts'),
  path.join(SRC, 'app/ai/service/ai.service.ts'),
  // The seam's legitimate consumers, all inside `app/ai` so none adds a dependency edge into Care
  // core. The list is explicit — not a wildcard — so a consumer appearing anywhere ELSE fails.
  //
  // Phase 2b (ADR 0013): the search service, for embeddings.
  path.join(SRC, 'app/ai/icd10/service/icd10-search.service.ts'),
  // Phase 2c: the RAG layer, for the chat model. (An earlier revision of this comment asserted the
  // search service would be the last consumer — it was wrong within the day. The invariant that
  // actually matters is not "how many" but "all inside app/ai", which the check below enforces.)
  path.join(SRC, 'app/ai/icd10/service/icd10-ask.service.ts'),
  // Phase 2d (booking agent): the tool-calling turn. Four files touch the seam — the orchestrator
  // (which calls `createWithTools`) plus two type-only imports, the tool DEFINITIONS and the
  // session's conversation-item type. All are inside `app/ai/agent`, so Care core still holds
  // no reference to the provider: a patient booking manually is unaffected by an OpenAI outage.
  path.join(SRC, 'app/ai/agent/service/booking-agent.service.ts'),
  path.join(SRC, 'app/ai/agent/prompt/booking-agent.prompt.ts'),
  path.join(SRC, 'app/ai/agent/types.ts'),
  path.join(SRC, 'app/ai/agent/service/agent-sessions.ts'),
]);

function tsFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...tsFilesUnder(full));
    } else if (full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

const APP_AND_LIB = [
  ...tsFilesUnder(path.join(SRC, 'app')),
  ...tsFilesUnder(path.join(SRC, 'lib')),
  path.join(SRC, 'routes.ts'),
  path.join(SRC, 'app.ts'),
  path.join(SRC, 'server.ts'),
];

// Any import/require whose specifier resolves into the given source subtree.
function importsFrom(file: string, subtree: 'ai' | 'llm-client'): boolean {
  const source = readFileSync(file, 'utf8');
  const pattern =
    subtree === 'ai'
      ? /(?:from|require\()\s*['"]([^'"]*\/app\/ai\/[^'"]*|[^'"]*\.\.\/ai\/[^'"]*)['"]/g
      : /(?:from|require\()\s*['"]([^'"]*llm-client[^'"]*)['"]/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    // Resolve relative to the importing file and check the target is inside the subtree.
    const resolved = specifier.startsWith('.')
      ? path.resolve(path.dirname(file), specifier)
      : specifier;
    const marker = subtree === 'ai' ? path.join(SRC, 'app', 'ai') : 'llm-client';
    if (resolved.includes(marker)) return true;
  }
  return false;
}

describe('architecture — nothing in Care core depends on the ai module (case 31)', () => {
  it('should find no importer of src/app/ai/** outside the module, the mount and the DI container', () => {
    const offenders = APP_AND_LIB.filter(
      (file) =>
        !file.startsWith(path.join(SRC, 'app', 'ai')) &&
        !ALLOWED_AI_IMPORTERS.has(file) &&
        importsFrom(file, 'ai'),
    ).map((file) => path.relative(SRC, file));

    expect(offenders).toEqual([]);
  });

  it('should find no importer of src/lib/llm-client/** outside the named consumers', () => {
    const offenders = APP_AND_LIB.filter(
      (file) =>
        !file.startsWith(path.join(SRC, 'lib', 'llm-client')) &&
        !ALLOWED_LLM_IMPORTERS.has(file) &&
        importsFrom(file, 'llm-client'),
    ).map((file) => path.relative(SRC, file));

    expect(offenders).toEqual([]);
  });

  // The structural rule behind the allow-list: however many consumers there are, every one of them
  // must live inside `app/ai`. This is what actually keeps a provider outage away from Care core.
  it('should keep every provider-seam consumer inside app/ai', () => {
    const consumers = APP_AND_LIB.filter(
      (file) =>
        !file.startsWith(path.join(SRC, 'lib', 'llm-client')) &&
        file !== path.join(SRC, 'lib/di/container.ts') &&
        importsFrom(file, 'llm-client'),
    ).map((file) => path.relative(SRC, file));

    expect(consumers.length).toBeGreaterThan(0);
    for (const consumer of consumers) {
      expect(consumer.startsWith('app/ai/')).toBe(true);
    }
  });

  // ADR 0010's binding constraint is that ONE FOLDER imports the SDK — `src/lib/llm-client/`.
  // Phase 2b added a second file INSIDE that folder (embeddings.ts) rather than a second folder,
  // precisely so this invariant stays literally true.
  it('should import the `openai` SDK only inside the lib/llm-client provider seam', () => {
    const importers = [...tsFilesUnder(path.join(SRC, 'app')), ...tsFilesUnder(path.join(SRC, 'lib'))]
      .filter((file) => /(?:from|require\()\s*['"]openai['"]/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file))
      .sort();

    expect(importers).toEqual(['lib/llm-client/embeddings.ts', 'lib/llm-client/llm-client.ts']);
    for (const importer of importers) {
      expect(path.dirname(importer)).toBe('lib/llm-client');
    }
  });

  it('should have NO module other than ai referencing the AI_SERVICE / AI_SPEND_GUARD tokens', () => {
    const offenders = APP_AND_LIB.filter(
      (file) => !file.startsWith(path.join(SRC, 'app', 'ai')) && !ALLOWED_AI_IMPORTERS.has(file),
    )
      .filter((file) => {
        const source = readFileSync(file, 'utf8');
        return /\bAI_SERVICE\b|\bAI_SPEND_GUARD\b/.test(source);
      })
      .map((file) => path.relative(SRC, file));

    expect(offenders).toEqual([]);
  });

  // Phase 2d (booking agent): the edge is ONE-WAY. The agent calls booking; booking never calls the
  // agent. A patient booking manually must be completely unaffected by an OpenAI outage, which is
  // only true while no core path — consultations, schedules, doctors, discovery — holds a reference
  // to the agent's DI tokens. `src/app/ai/routes.ts` mounts the sub-router and is inside `app/ai`.
  it('should have NO module outside app/ai/agent referencing the BOOKING_AGENT_* tokens', () => {
    const offenders = APP_AND_LIB.filter(
      (file) => !file.startsWith(path.join(SRC, 'app', 'ai', 'agent')),
    )
      .filter((file) => /\bBOOKING_AGENT_(?:SERVICE|CONTROLLER|TOOLS)\b/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));

    // Only the central DI container may register them.
    expect(offenders).toEqual([]);
  });

  it('should keep the booking agent out of every core booking path (the edge is one-way)', () => {
    for (const module of ['consultations', 'schedules', 'doctors', 'doctors-discovery', 'patients']) {
      for (const file of tsFilesUnder(path.join(SRC, 'app', module))) {
        // IMPORT SPECIFIERS only — a doc-reference comment ("docs/booking-agent/spec.md §7") is a
        // pointer, not a dependency edge.
        expect(readFileSync(file, 'utf8')).not.toMatch(
          /(?:from|require\()\s*['"][^'"]*(?:app\/ai|\.\.\/ai\/|booking-agent|llm-client)[^'"]*['"]/,
        );
      }
    }
  });

  it('should keep /api/health free of any AI or provider probe (AI availability is not readiness)', () => {
    const healthFiles = tsFilesUnder(path.join(SRC, 'app', 'health'));
    expect(healthFiles.length).toBeGreaterThan(0);
    for (const file of healthFiles) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/llm-client|openai|breaker|app\/ai/i);
    }
  });

  it('should keep AI output out of every clinical write path (advisory, never clinical — rule 1)', () => {
    for (const module of ['records', 'consultations']) {
      for (const file of tsFilesUnder(path.join(SRC, 'app', module))) {
        const source = readFileSync(file, 'utf8');
        expect(source).not.toMatch(/app\/ai|llm-client|ai_inferences/);
      }
    }
  });

  // The ai module owns exactly two tables and touches no other. `icd10_codes` (Phase 2b) is a
  // PUBLIC REFERENCE catalog, not clinical or patient data, and is read-only on the request path —
  // its sole writer is scripts/ingest-icd10.ts, an operator job outside the scanned roots.
  //
  // NOTE the character class includes digits: it previously did not, so `icd10_codes` matched as
  // the table `icd` — an assertion that would have silently stopped catching a real new table.
  it('should touch exactly two tables from the ai module: ai_inferences and icd10_codes', () => {
    const tables = new Set<string>();
    for (const file of tsFilesUnder(path.join(SRC, 'app', 'ai'))) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/conn\(['"]([a-z0-9_]+)['"]\)|FROM\s+([a-z0-9_]+)/g)) {
        const table = match[1] ?? match[2];
        if (table) tables.add(table);
      }
    }
    expect([...tables].sort()).toEqual(['ai_inferences', 'icd10_codes']);
  });
});
