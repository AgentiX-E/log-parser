/**
 * Exact, per-call LLM cost accounting.
 *
 * Without a ledger, "we reduced token usage" is unfalsifiable and ablation
 * tables cannot be produced. The previous implementation incremented a single
 * counter once per *cluster*, so a cluster that needed three self-reflection
 * rounds was billed as one call and one round's tokens — under-reporting cost by
 * up to 4x.
 *
 * The ledger records every round-trip with its model, tier, batch, cluster,
 * sample count, prompt/completion split, latency and outcome. From that it can
 * derive the only two numbers that matter for a cost/accuracy trade-off:
 *
 * - tokens per 1,000 log lines
 * - estimated cost per 1,000 log lines
 */

import type { MatchTier } from '../templating/TemplateRegex.js';

/** Why an LLM call happened. */
export type LlmCallTier = MatchTier | 'batch' | 'cold-start';

/** One LLM round-trip. */
export interface LlmCallRecord {
  readonly sequence: number;
  readonly timestamp: number;
  readonly modelId: string;
  readonly tier: LlmCallTier;
  readonly batchId: string;
  readonly partitionId: number;
  readonly sampleCount: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
  readonly outcome: 'template' | 'empty' | 'error';
}

/** Aggregated counters suitable for metrics endpoints and reports. */
export interface TokenLedgerTotals {
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly byModel: ReadonlyMap<string, { calls: number; tokens: number }>;
  readonly byTier: ReadonlyMap<LlmCallTier, { calls: number; tokens: number }>;
}

/** Input for {@link TokenLedger.record}. */
export interface LlmCallInput {
  readonly modelId: string;
  readonly tier: LlmCallTier;
  readonly batchId?: string;
  readonly partitionId?: number;
  readonly sampleCount?: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs?: number;
  readonly outcome?: 'template' | 'empty' | 'error';
}

/** Price per 1M tokens, in USD. */
export interface ModelPricing {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
}

/**
 * Public list prices used for reporting. Values are intentionally conservative
 * and dated; they exist so that cost comparisons are reproducible, not as a
 * billing system.
 */
export const DEFAULT_MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'deepseek/deepseek-chat': { inputPerMillion: 0.27, outputPerMillion: 1.1 },
  'deepseek/deepseek-reasoner': { inputPerMillion: 0.55, outputPerMillion: 2.19 },
  'openai/gpt-4o-mini': { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  'openai/gpt-4.1-mini': { inputPerMillion: 0.4, outputPerMillion: 1.6 },
  'ollama/qwen2.5:7b': { inputPerMillion: 0, outputPerMillion: 0 },
  'webllm/gemma-2-2b-it-q4f16_1-MLC': { inputPerMillion: 0, outputPerMillion: 0 },
};

/**
 * Append-only ledger with bounded memory.
 *
 * Records are kept in a ring buffer so that long-running services do not leak;
 * aggregate counters are always exact regardless of the buffer size.
 */
export class TokenLedger {
  private readonly records: LlmCallRecord[] = [];
  private sequence = 0;
  private prompts = 0;
  private completions = 0;
  private readonly byModel = new Map<string, { calls: number; tokens: number }>();
  private readonly byTier = new Map<LlmCallTier, { calls: number; tokens: number }>();

  /**
   * @param maxRecords - Ring-buffer capacity for detailed records. Default 1,000.
   * @param pricing - Price table override; merged over {@link DEFAULT_MODEL_PRICING}.
   */
  constructor(
    private readonly maxRecords = 1000,
    private readonly pricing: Readonly<Record<string, ModelPricing>> = DEFAULT_MODEL_PRICING,
  ) {}

  /** Record one round-trip and return the stored entry. */
  record(input: LlmCallInput): LlmCallRecord {
    const promptTokens = Math.max(0, input.promptTokens);
    const completionTokens = Math.max(0, input.completionTokens);
    const tokens = promptTokens + completionTokens;

    const entry: LlmCallRecord = {
      sequence: this.sequence++,
      timestamp: Date.now(),
      modelId: input.modelId,
      tier: input.tier,
      batchId: input.batchId ?? '',
      partitionId: input.partitionId ?? -1,
      sampleCount: input.sampleCount ?? 0,
      promptTokens,
      completionTokens,
      latencyMs: input.latencyMs ?? 0,
      outcome: input.outcome ?? 'template',
    };

    this.records.push(entry);
    if (this.records.length > this.maxRecords) this.records.shift();

    this.prompts += promptTokens;
    this.completions += completionTokens;

    this.bump(this.byModel, input.modelId, tokens);
    this.bump(this.byTier, input.tier, tokens);
    return entry;
  }

  private bump<K>(map: Map<K, { calls: number; tokens: number }>, key: K, tokens: number): void {
    const current = map.get(key) ?? { calls: 0, tokens: 0 };
    map.set(key, { calls: current.calls + 1, tokens: current.tokens + tokens });
  }

  /** Aggregate counters. */
  get totals(): TokenLedgerTotals {
    return {
      calls: this.sequence,
      promptTokens: this.prompts,
      completionTokens: this.completions,
      totalTokens: this.prompts + this.completions,
      byModel: new Map(this.byModel),
      byTier: new Map(this.byTier),
    };
  }

  /** Detailed records currently in the ring buffer, oldest first. */
  get entries(): readonly LlmCallRecord[] {
    return this.records;
  }

  /** Tokens consumed per 1,000 processed log lines. */
  tokensPerThousandLines(processedLines: number): number {
    if (processedLines <= 0) return 0;
    return ((this.prompts + this.completions) / processedLines) * 1000;
  }

  /** Cost in USD, or `null` when any used model has no price entry. */
  estimatedCostUsd(): number | null {
    let cost = 0;
    for (const modelId of this.byModel.keys()) {
      const price = this.pricing[modelId];
      if (!price) return null;
      const records = this.aggregateForModel(modelId);
      cost +=
        (records.promptTokens / 1_000_000) * price.inputPerMillion +
        (records.completionTokens / 1_000_000) * price.outputPerMillion;
    }
    return cost;
  }

  /** Cost in USD for a stated line count, or `null` when pricing is unknown. */
  costPerThousandLines(processedLines: number): number | null {
    const cost = this.estimatedCostUsd();
    if (cost === null || processedLines <= 0) return null;
    return (cost / processedLines) * 1000;
  }

  private aggregateForModel(modelId: string): { promptTokens: number; completionTokens: number } {
    let promptTokens = 0;
    let completionTokens = 0;
    for (const record of this.records) {
      if (record.modelId !== modelId) continue;
      promptTokens += record.promptTokens;
      completionTokens += record.completionTokens;
    }
    // Records may have been evicted from the ring buffer; fall back to a
    // proportional split of the exact totals so the estimate stays monotonic.
    // `byModel` is the loop source in every caller, so the entry exists.
    const totals = this.byModel.get(modelId)!;
    const observed = promptTokens + completionTokens;
    if (observed === 0) {
      // No record survives for this model — which is the state of *every* model in a
      // ledger restored from a snapshot, because aggregates are what persists. The
      // global prompt/completion split is still known, and it is the only defensible
      // estimate of one model's split: the model's share of the global total is how
      // busy it was, not how much it wrote. Reading it as a mix prices every
      // restored token at the input rate, which under-reports `deepseek-chat` by
      // roughly half on a mixed workload (0.27/M input against 1.1/M output).
      const global = this.prompts + this.completions;
      const share = global === 0 ? 0.5 : this.prompts / global;
      return { promptTokens: totals.tokens * share, completionTokens: totals.tokens * (1 - share) };
    }
    if (observed >= totals.tokens) return { promptTokens, completionTokens };
    const scale = totals.tokens / observed;
    return { promptTokens: promptTokens * scale, completionTokens: completionTokens * scale };
  }

  /** Serialize for persistence. Aggregates are preserved; records are not. */
  toJSON(): Record<string, unknown> {
    return {
      calls: this.sequence,
      promptTokens: this.prompts,
      completionTokens: this.completions,
      byModel: Object.fromEntries(this.byModel),
      byTier: Object.fromEntries(this.byTier),
    };
  }

  /** Restore aggregates previously produced by {@link toJSON}. */
  restore(state: Record<string, unknown>): void {
    const countOr = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
    this.sequence = countOr(state.calls, this.sequence);
    this.prompts = countOr(state.promptTokens, this.prompts);
    this.completions = countOr(state.completionTokens, this.completions);
    // Detailed records belong to the ledger this snapshot replaces. Keeping them
    // let stale per-model detail outvote the restored aggregates when pricing
    // (`aggregateForModel` trusts a record whose total already meets the restored
    // one), and left `entries` describing a run that no longer exists.
    this.records.length = 0;
    this.byModel.clear();
    this.byTier.clear();
    const readAggregates = (value: unknown): Array<[string, { calls: number; tokens: number }]> => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
      const rows: Array<[string, { calls: number; tokens: number }]> = [];
      for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (typeof raw !== 'object' || raw === null) continue;
        const row = raw as Record<string, unknown>;
        const calls = row['calls'];
        const tokens = row['tokens'];
        if (typeof calls !== 'number' || !Number.isFinite(calls) || calls < 0) continue;
        if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) continue;
        rows.push([key, { calls, tokens }]);
      }
      return rows;
    };
    for (const [key, row] of readAggregates(state.byModel)) this.byModel.set(key, row);
    for (const [key, row] of readAggregates(state.byTier)) {
      this.byTier.set(key as LlmCallTier, row);
    }
  }
}

/** Hard budget for LLM spending, enforced before each round-trip. */
export interface TokenBudget {
  /** Maximum cumulative tokens across the lifetime of the pipeline. */
  readonly maxTotalTokens?: number;
  /** Maximum number of LLM round-trips. */
  readonly maxCalls?: number;
  /**
   * Maximum tokens per 1,000 processed lines. Evaluated lazily: the pipeline
   * asks before each call, so the budget adapts to traffic instead of time.
   */
  readonly maxTokensPerThousandLines?: number;
}

/** Decision returned by {@link BudgetGuard.check}. */
export interface BudgetDecision {
  readonly allowed: boolean;
  readonly reason?: 'call-budget' | 'token-budget' | 'rate-budget';
}

/** Enforces a {@link TokenBudget} against a {@link TokenLedger}. */
export class BudgetGuard {
  constructor(
    private readonly budget: TokenBudget,
    private readonly ledger: TokenLedger,
  ) {}

  /** True when no limits are configured. */
  get unlimited(): boolean {
    return (
      this.budget.maxTotalTokens === undefined &&
      this.budget.maxCalls === undefined &&
      this.budget.maxTokensPerThousandLines === undefined
    );
  }

  check(processedLines: number): BudgetDecision {
    const totals = this.ledger.totals;
    if (this.budget.maxCalls !== undefined && totals.calls >= this.budget.maxCalls) {
      return { allowed: false, reason: 'call-budget' };
    }
    if (
      this.budget.maxTotalTokens !== undefined &&
      totals.totalTokens >= this.budget.maxTotalTokens
    ) {
      return { allowed: false, reason: 'token-budget' };
    }
    if (this.budget.maxTokensPerThousandLines !== undefined && processedLines > 0) {
      const rate = this.ledger.tokensPerThousandLines(processedLines);
      if (rate > this.budget.maxTokensPerThousandLines) {
        return { allowed: false, reason: 'rate-budget' };
      }
    }
    return { allowed: true };
  }
}
