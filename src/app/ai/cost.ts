// Estimated-cost helper (ai spec §7.4, §14.2, §15.2).
//
// OBSERVABILITY ONLY. Enforcement is always TOKENS (ADR 0012) — nothing in this module ever gates a
// request on money. Consequence: a stale or wrong price can make a LOG FIELD misleading but cannot
// cause an overspend.
//
// The committed price envs are unverified PLACEHOLDERS and default to `0`, which means "cost
// estimation off" — hence the `undefined` return, so a log line omits the field entirely rather than
// asserting a confident `$0.00`.
//
// Lives in its own tiny module because two very different callers need it: AiService (the per-request
// outcome log) and scripts/purge-ai-inferences.ts (the purge summary), and the script deliberately
// does not boot the DI container.
export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricePer1mInput: number,
  pricePer1mOutput: number,
): number | undefined {
  if (pricePer1mInput <= 0 && pricePer1mOutput <= 0) return undefined;
  const usd =
    (inputTokens / 1_000_000) * pricePer1mInput + (outputTokens / 1_000_000) * pricePer1mOutput;
  // Six decimals: a single parse costs fractions of a cent, so rounding to 2 would print 0.
  return Math.round(usd * 1_000_000) / 1_000_000;
}
