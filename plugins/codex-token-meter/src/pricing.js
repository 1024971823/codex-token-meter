// Cost estimation for Codex token usage.
//
// Prices are OpenAI API list prices in USD per 1M tokens, checked against
// the official pricing page (https://platform.openai.com/docs/pricing) on
// 2026-11-22. The official page is the source of truth: list prices change
// often, models are retired, and Codex/ChatGPT subscription pricing is a
// different thing entirely — this is an *estimate*, never a bill.
//
// How the math works (see estimateCost):
// - input_tokens already includes cached_input_tokens and
//   cache_write_input_tokens, so uncached input = input - cached. Charging
//   cache-write tokens at the standard input rate inside the input line
//   means they are never double-counted; there is no separate cache-write
//   charge (the rollout records do not carry a cache TTL, so OpenAI's
//   separate cache-write rates cannot be applied faithfully).
// - output_tokens already includes reasoning_output_tokens (reasoning is
//   billed as output), so output is charged once at the output rate.
// - Unknown models return null, never $0: reporting $0 would look like a
//   free session. Use a pricing override (see loadPricing) for those.

import fs from 'node:fs';

export const PRICING_DATE = '2026-11-22';
export const PRICING_SOURCE = 'https://platform.openai.com/docs/pricing';
export const PRICING_CURRENCY = 'USD';

// { input, cached, output } — USD per 1M tokens. `cacheWrite` is optional and
// defaults to `input` (see above); an override may set it explicitly.
export const PRICING = {
  // GPT-5 family (Codex's main line; gpt-5-codex is priced identically to gpt-5)
  'gpt-5': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5-codex': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5.1': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5.1-codex': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5.1-codex-mini': { input: 0.25, cached: 0.025, output: 2 },
  'gpt-5.1-codex-max': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5-mini': { input: 0.25, cached: 0.025, output: 2 },
  'gpt-5-nano': { input: 0.05, cached: 0.005, output: 0.4 },
  'gpt-5.2-codex': { input: 1.75, cached: 0.175, output: 14 },
  'gpt-5.3-codex': { input: 1.75, cached: 0.175, output: 14 },
  'gpt-5.4': { input: 2.5, cached: 0.25, output: 15 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, cached: 0.02, output: 1.25 },
  'gpt-5.5': { input: 5, cached: 0.5, output: 30 },
  // gpt-5.6-sol was on promotional pricing at least through 2026-11-30.
  'gpt-5.6-sol': { input: 4, cached: 0.4, output: 20 },
  'gpt-5.6-terra': { input: 2, cached: 0.2, output: 12 },
  'gpt-5.6-luna': { input: 0.2, cached: 0.02, output: 1.2 },
  // GPT-4.1 family
  'gpt-4.1': { input: 2, cached: 0.5, output: 8 },
  'gpt-4.1-mini': { input: 0.4, cached: 0.1, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, cached: 0.025, output: 0.4 },
  // GPT-6 family (named replacements for the GPT-5 line)
  'gpt-6.1-sol': { input: 2, cached: 0.1, output: 10 },
  'gpt-6.2-sol': { input: 2, cached: 0.1, output: 10 },
  'gpt-6-astra': { input: 10, cached: 1, output: 50 },
  'gpt-6.2-astra': { input: 8, cached: 0.4, output: 40 },
  'gpt-6.3-astra': { input: 8, cached: 0.4, output: 40 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, output: 5 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  // Claude 5.5 family (platform.claude.com pricing, effective 2026-11-09).
  // Opus/Sonnet 5.5 cache reads are 0.05x base input; Haiku 5.5 is tiered by
  // prompt length — this row is the <=100k tier, large prompts cost 5x.
  'claude-opus-5-5': { input: 4, cached: 0.2, cacheWrite: 5, output: 20 },
  'claude-fable-5-2': { input: 8, cached: 0.2, cacheWrite: 10, output: 40 },
  'claude-opus-5': { input: 5, cached: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-sonnet-5': { input: 2, cached: 0.2, cacheWrite: 2.5, output: 10 },
  // MiniMax open platform (platform.minimax.io/docs/pricing): m4 cache write = input rate.
  'minimax-m4': { input: 0.8, cached: 0.05, cacheWrite: 0.8, output: 3.1 },
  'minimax-m3.1-flash': { input: 0.15, cached: 0.015, cacheWrite: 0.15, output: 0.6 },
  'claude-sonnet-5-5': { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
  // Anthropic Claude (https://www.anthropic.com/pricing): cached = cache read,
  // cacheWrite = 5-minute cache write. Used for Claude Code / Antigravity.
  'claude-opus-4-5': { input: 5, cached: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-1': { input: 15, cached: 1.5, cacheWrite: 18.75, output: 75 },
  'claude-opus-4': { input: 15, cached: 1.5, cacheWrite: 18.75, output: 75 },
  'claude-sonnet-4-5': { input: 3, cached: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-sonnet-4': { input: 3, cached: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-3-7-sonnet': { input: 3, cached: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-haiku-4-5': { input: 1, cached: 0.1, cacheWrite: 1.25, output: 5 },
  'claude-3-5-haiku': { input: 0.8, cached: 0.08, cacheWrite: 1, output: 4 },
  // Z.ai GLM (docs.z.ai/guides/overview/pricing, Nov 2026).
  'glm-5.4': { input: 1.4, cached: 0.26, output: 4.4 },
  'glm-5.3': { input: 1.4, cached: 0.26, output: 4.4 },
  'glm-5.3-flash': { input: 0.15, cached: 0.03, output: 0.5 },
  'glm-5.3-flashx': { input: 0.37, cached: 0.075, output: 1.25 },
  // Amazon Ergo open-weight coding model (aws.amazon.com/products/ergo/pricing, Dec 2026).
  'ergo-1-0': { input: 1, cached: 0.03, cacheWrite: 1.25, output: 3 },
  // Google Gemini (https://ai.google.dev/gemini-api/docs/pricing), prompts <= 200k tokens.
  // Gemini 4 prices are the introductory rates in effect through 2026-11-30
  // (they double for Carbon/Argon afterwards — this table is re-checked upstream).
  'gemini-4-carbon': { input: 4, cached: 0.2, output: 20 }, // standard rates since 2026-12-01 (intro ended)
  'gemini-4-argon': { input: 4, cached: 0.2, output: 20 }, // argon calls route to carbon from 2026-12-15
  'gemini-4-neon': { input: 3, cached: 0.15, output: 15 },
  'gemini-4-hydrogen': { input: 1.5, cached: 0.075, output: 7.5 },
  'gemini-3.1-pro': { input: 2, cached: 0.2, output: 12 },
  'gemini-3-pro': { input: 2, cached: 0.2, output: 12 },
  'gemini-3.8-flash': { input: 0.75, cached: 0.075, output: 3.75 },
  'gemini-3.7-flash': { input: 0.75, cached: 0.075, output: 3.75 },
  'gemini-3.6-flash': { input: 0.75, cached: 0.075, output: 3.75 },
  'gemini-3.5-flash': { input: 1.5, cached: 0.15, output: 9 },
  'gemini-3.5-flash-lite': { input: 0.3, cached: 0.03, output: 2.5 },
  'gemini-3-flash': { input: 0.5, cached: 0.05, output: 3 },
  'gemini-3.1-flash-lite': { input: 0.25, cached: 0.025, output: 1.5 },
  'gemini-2.5-pro': { input: 1.25, cached: 0.125, output: 10 },
  'gemini-2.5-flash': { input: 0.3, cached: 0.03, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, cached: 0.01, output: 0.4 },
};

// Aliases resolved after normalization (Antigravity display ids, effort variants).
const MODEL_ALIASES = [
  [/^claude-(opus|sonnet|haiku)-(\d)\.(\d)$/, 'claude-$1-$2-$3'],
  [/^claude-(\d)\.(\d)-(opus|sonnet|haiku)$/, 'claude-$3-$1-$2'],
  [/^(gemini-[\d.]+-(?:pro|flash(?:-lite)?|hydrogen|carbon|argon|neon))(?:-preview)?(?:-(?:tiered-)?(?:x?high|medium|low|extra-low|thinking))?$/, '$1'],
];

/** Normalizes a model id for lookup: lowercase, trims, drops a dated snapshot suffix. */
export function normalizeModelName(model) {
  if (!model || typeof model !== 'string') return null;
  let name = model.trim().toLowerCase();
  // gpt-5-2025-08-07 -> gpt-5 ; gpt-5-codex-2025-09-15 -> gpt-5-codex
  name = name.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  // claude-sonnet-4-5-20250929 -> claude-sonnet-4-5 ; also strips Bedrock/Vertex-style prefixes.
  name = name.replace(/-\d{8}$/, '').replace(/^(?:anthropic\.|models\/)/, '').replace(/@\d{8}$/, '').replace(/-v\d+:\d+$/, '');
  // Router/provider prefixes: z-ai/glm-5.4 -> glm-5.4, amazon/ergo-1.0 -> ergo-1.0.
  name = name.replace(/^[a-z0-9][a-z0-9-]*\//, '');
  // Effort/tier suffixes on Claude ids: claude-opus-5-5-high -> claude-opus-5-5.
  name = name.replace(/^(claude-[a-z]+-\d+(?:-\d+)?)-(?:x?high|max|medium|low)$/, '$1');
  return name || null;
}

export function getModelPricing(model, table = PRICING) {
  const name = normalizeModelName(model);
  if (!name || !table) return null;
  if (table[name]) return table[name];
  for (const [re, to] of MODEL_ALIASES) {
    const alias = name.replace(re, to);
    if (alias !== name && table[alias]) return table[alias];
  }
  return null;
}

function validRate(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function normalizePricingEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const { input, cached, output, cacheWrite } = entry;
  if (!validRate(input) || !validRate(output)) return null;
  return {
    input,
    cached: validRate(cached) ? cached : input,
    output,
    ...(validRate(cacheWrite) ? { cacheWrite } : {}),
  };
}

/** Merges user-supplied pricing (model -> {input, cached, output}) over the built-in table. */
export function mergePricing(custom) {
  if (!custom || typeof custom !== 'object') return { ...PRICING };
  const table = { ...PRICING };
  const models = custom.models && typeof custom.models === 'object' ? custom.models : custom;
  for (const [model, entry] of Object.entries(models)) {
    const name = normalizeModelName(model);
    const priced = normalizePricingEntry(entry);
    if (name && priced) table[name] = priced;
  }
  return table;
}

/**
 * Resolves the pricing table. Precedence: --pricing-file > the
 * CODEX_TOKEN_METER_PRICING env var (JSON) > built-in table.
 * Returns { table, source: 'file' | 'env' | 'builtin', date }.
 * A malformed override throws, so a typo never silently falls back to stale prices.
 */
export function loadPricing({ pricingFile, env = process.env } = {}) {
  if (pricingFile) {
    const parsed = JSON.parse(fs.readFileSync(pricingFile, 'utf8'));
    return { table: mergePricing(parsed), source: 'file', date: parsed.date || PRICING_DATE };
  }
  const raw = env.CODEX_TOKEN_METER_PRICING;
  if (raw) {
    const parsed = JSON.parse(raw);
    return { table: mergePricing(parsed), source: 'env', date: parsed.date || PRICING_DATE };
  }
  return { table: { ...PRICING }, source: 'builtin', date: PRICING_DATE };
}

/**
 * Estimates the cost of one usage record for one model.
 * Returns null for an unknown/unpriced model (never $0), otherwise
 * { cost, currency: 'USD', model, priced: true,
 *   breakdown: { input, cached, output } } — dollar amounts per component.
 * `usage` is the store's normalized shape {input, cached, cacheWrite, output, reasoning, total}.
 */
export function estimateCost(usage, model, table = PRICING) {
  const rate = getModelPricing(model, table);
  if (!rate) return null;
  const u = usage || {};
  const input = Math.max(0, u.input || 0);
  // cached is a subset of input; clamp so corrupt records cannot go negative.
  const cached = Math.min(Math.max(0, u.cached || 0), input);
  // Providers with a distinct cache-write price (Anthropic) bill those tokens
  // separately; otherwise they stay inside the uncached input line.
  const cacheWrite = rate.cacheWrite != null ? Math.min(Math.max(0, u.cacheWrite || 0), input - cached) : 0;
  const uncached = input - cached - cacheWrite;
  const output = Math.max(0, u.output || 0);
  // Without a cacheWrite rate those tokens stay in the uncached input line
  // (see the header comment). Reasoning
  // tokens are already inside `output` and are charged at the output rate.
  const breakdown = {
    input: (uncached * rate.input) / 1e6,
    cached: (cached * rate.cached) / 1e6,
    cacheWrite: (cacheWrite * (rate.cacheWrite || 0)) / 1e6,
    output: (output * rate.output) / 1e6,
  };
  return {
    cost: breakdown.input + breakdown.cached + breakdown.cacheWrite + breakdown.output,
    currency: PRICING_CURRENCY,
    model: normalizeModelName(model),
    priced: true,
    breakdown,
  };
}

/** Sums estimateCost() over a {model -> usage} map. Returns {cost, priced} where priced is false if any model with usage is unpriced. */
export function estimateCostByModel(byModel, table = PRICING) {
  let cost = 0;
  let priced = true;
  let any = false;
  let pricedCount = 0;
  for (const [model, usage] of Object.entries(byModel || {})) {
    if (!usage || !(usage.total > 0)) continue;
    any = true;
    const est = estimateCost(usage, model, table);
    if (!est) {
      priced = false;
      continue;
    }
    pricedCount++;
    cost += est.cost;
  }
  // No usage at all costs $0 and is fully priced; a partial sum (some model
  // unpriced) keeps priced=false so callers never present it as exact.
  return { cost: any ? cost : 0, priced, any, pricedCount };
}
