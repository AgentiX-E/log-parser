/**
 * Cost accounting for benchmark runs.
 *
 * Every published comparison must carry a cost figure alongside its accuracy,
 * otherwise "state of the art" reduces to "spend more tokens". The numbers here
 * are list prices, not invoices: they exist so that two systems can be compared
 * per 1,000 log lines on the same date.
 */

import { DEFAULT_MODEL_PRICING, type ModelPricing } from '../control/TokenLedger.js';

/**
 * Share of a total-token figure attributed to the prompt when a provider only
 * reports a total. Log-parsing prompts are sample-heavy: several examples plus
 * instructions per group, and a template per group as output.
 */
export const DEFAULT_PROMPT_SHARE = 0.75;

/** Token usage and its derived cost, normalised to 1,000 processed lines. */
export interface CostBreakdown {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** Estimated list-price cost in USD. */
  readonly usd: number;
  readonly tokensPerThousandLines: number;
  readonly usdPerThousandLines: number;
  /** False when the model has no price entry, in which case `usd` is 0. */
  readonly priced: boolean;
}

/** Input accepted by {@link estimateCost}. */
export interface CostInput {
  /** Number of log lines the usage refers to. */
  readonly lines: number;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  /** Model identifier used to look up a price. */
  readonly model?: string;
  /** Price table override, e.g. an enterprise contract. */
  readonly pricingTable?: Readonly<Record<string, ModelPricing>>;
  /**
   * Exact USD already computed by a per-model ledger, for runs that spend on
   * more than one model (cheap extractor + strong reflector). When finite it
   * wins over the single-model `model` × token approximation; token arithmetic
   * is unchanged. Omitted by every single-model caller, so those stay identical.
   */
  readonly exactUsd?: number;
}

/** Zeroed breakdown, used when a system performs no paid work. */
export const ZERO_COST: CostBreakdown = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  usd: 0,
  tokensPerThousandLines: 0,
  usdPerThousandLines: 0,
  priced: true,
};

interface TokenSplit {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

/**
 * Reconcile whatever subset of prompt / completion / total a caller knows.
 *
 * Providers differ: some report both sides, some only a total, some omit usage
 * entirely for cached responses. A single reconciliation point keeps the cost
 * arithmetic honest instead of quietly treating a missing side as zero.
 */
function splitTokens(input: CostInput): TokenSplit {
  const { promptTokens, completionTokens, totalTokens } = input;

  if (promptTokens !== undefined && completionTokens !== undefined) {
    return {
      promptTokens,
      completionTokens,
      totalTokens: totalTokens ?? promptTokens + completionTokens,
    };
  }

  if (promptTokens !== undefined) {
    const total = totalTokens ?? promptTokens;
    return {
      promptTokens,
      completionTokens: Math.max(0, total - promptTokens),
      totalTokens: total,
    };
  }

  if (completionTokens !== undefined) {
    const total = totalTokens ?? completionTokens;
    return {
      promptTokens: Math.max(0, total - completionTokens),
      completionTokens,
      totalTokens: total,
    };
  }

  const total = totalTokens ?? 0;
  const prompt = Math.round(total * DEFAULT_PROMPT_SHARE);
  return { promptTokens: prompt, completionTokens: total - prompt, totalTokens: total };
}

/**
 * Look up list pricing for a model.
 *
 * Accepts both exact table keys (`deepseek/deepseek-chat`) and bare model ids
 * (`deepseek-chat`), because benchmark systems are configured with whichever
 * form their provider uses.
 */
export function resolvePricing(
  model: string | undefined,
  pricingTable: Readonly<Record<string, ModelPricing>> = DEFAULT_MODEL_PRICING,
): ModelPricing | undefined {
  if (model === undefined) return undefined;

  const exact = pricingTable[model];
  if (exact) return exact;

  const suffix = `/${model}`;
  for (const [key, pricing] of Object.entries(pricingTable)) {
    if (key.endsWith(suffix)) return pricing;
  }
  return undefined;
}

/**
 * Convert token usage into a normalised cost breakdown.
 *
 * @example
 * estimateCost({ lines: 2000, totalTokens: 230_000, model: 'deepseek-chat' })
 */
export function estimateCost(input: CostInput): CostBreakdown {
  const { lines } = input;
  const { promptTokens, completionTokens, totalTokens } = splitTokens(input);
  const pricing = resolvePricing(input.model, input.pricingTable);

  const approximatedUsd = pricing
    ? (promptTokens / 1_000_000) * pricing.inputPerMillion +
      (completionTokens / 1_000_000) * pricing.outputPerMillion
    : 0;
  // A per-model ledger already priced each model at its own rate. A finite exact
  // figure wins; NaN/undefined are ignored so a broken ledger can never publish
  // a NaN price. Single-model callers omit it and see the identical number.
  const exactUsd = Number.isFinite(input.exactUsd) ? (input.exactUsd as number) : undefined;
  const usd = exactUsd ?? approximatedUsd;

  const perThousand = (value: number): number => (lines > 0 ? (value * 1000) / lines : 0);

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    usd,
    tokensPerThousandLines: perThousand(totalTokens),
    usdPerThousandLines: perThousand(usd),
    // A run that consumed no tokens costs exactly zero at any price, so it is
    // priced even when the model has no table entry. Reporting `n/a` there would
    // make a free system look unmeasured.
    priced: pricing !== undefined || exactUsd !== undefined || totalTokens === 0,
  };
}
