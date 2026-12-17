/**
 * Cost accounting and budget enforcement.
 *
 * The ledger exists because the previous implementation counted one call per
 * cluster, which under-reported a three-round self-reflection as a single call
 * and one round's tokens. These tests pin down the arithmetic that all cost
 * claims in the reports depend on.
 */
import { describe, it, expect } from 'vitest';
import { BudgetGuard, DEFAULT_MODEL_PRICING, TokenLedger } from '../../src/control/TokenLedger.js';

describe('TokenLedger', () => {
  it('starts empty', () => {
    const ledger = new TokenLedger();
    expect(ledger.totals.calls).toBe(0);
    expect(ledger.totals.totalTokens).toBe(0);
    expect(ledger.tokensPerThousandLines(1000)).toBe(0);
    expect(ledger.estimatedCostUsd()).toBe(0);
  });

  it('records prompt and completion tokens separately', () => {
    const ledger = new TokenLedger();
    ledger.record({
      modelId: 'deepseek/deepseek-chat',
      tier: 'batch',
      promptTokens: 100,
      completionTokens: 20,
    });

    const totals = ledger.totals;
    expect(totals.calls).toBe(1);
    expect(totals.promptTokens).toBe(100);
    expect(totals.completionTokens).toBe(20);
    expect(totals.totalTokens).toBe(120);
  });

  it('clamps negative token counts to zero', () => {
    const ledger = new TokenLedger();
    ledger.record({
      modelId: 'deepseek/deepseek-chat',
      tier: 'batch',
      promptTokens: -10,
      completionTokens: -1,
    });
    expect(ledger.totals.totalTokens).toBe(0);
  });

  it('aggregates by model and by tier', () => {
    const ledger = new TokenLedger();
    ledger.record({ modelId: 'm1', tier: 'batch', promptTokens: 10, completionTokens: 5 });
    ledger.record({ modelId: 'm1', tier: 'loose', promptTokens: 20, completionTokens: 5 });
    ledger.record({ modelId: 'm2', tier: 'batch', promptTokens: 7, completionTokens: 3 });

    const totals = ledger.totals;
    expect(totals.byModel.get('m1')).toEqual({ calls: 2, tokens: 40 });
    expect(totals.byModel.get('m2')).toEqual({ calls: 1, tokens: 10 });
    expect(totals.byTier.get('batch')).toEqual({ calls: 2, tokens: 25 });
    expect(totals.byTier.get('loose')).toEqual({ calls: 1, tokens: 25 });
  });

  it('computes tokens per thousand lines', () => {
    const ledger = new TokenLedger();
    ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 500, completionTokens: 500 });
    expect(ledger.tokensPerThousandLines(10_000)).toBe(100);
    expect(ledger.tokensPerThousandLines(0)).toBe(0);
  });

  it('estimates USD cost from the price table', () => {
    const ledger = new TokenLedger(1000, {
      'test/model': { inputPerMillion: 1, outputPerMillion: 2 },
    });
    ledger.record({
      modelId: 'test/model',
      tier: 'batch',
      promptTokens: 1_000_000,
      completionTokens: 500_000,
    });
    expect(ledger.estimatedCostUsd()).toBeCloseTo(2, 6); // 1 + 1
  });

  it('returns null cost when a model has no price entry', () => {
    const ledger = new TokenLedger(1000, {});
    ledger.record({
      modelId: 'unknown/model',
      tier: 'batch',
      promptTokens: 10,
      completionTokens: 10,
    });
    expect(ledger.estimatedCostUsd()).toBeNull();
    expect(ledger.costPerThousandLines(1000)).toBeNull();
  });

  it('computes cost per thousand lines', () => {
    const ledger = new TokenLedger(1000, {
      'test/model': { inputPerMillion: 1, outputPerMillion: 0 },
    });
    ledger.record({
      modelId: 'test/model',
      tier: 'batch',
      promptTokens: 1_000_000,
      completionTokens: 0,
    });
    expect(ledger.costPerThousandLines(1_000_000)).toBeCloseTo(0.001, 9);
    expect(ledger.costPerThousandLines(0)).toBeNull();
  });

  it('prices local models at zero', () => {
    const ledger = new TokenLedger();
    ledger.record({
      modelId: 'ollama/qwen2.5:7b',
      tier: 'batch',
      promptTokens: 100_000,
      completionTokens: 10_000,
    });
    expect(ledger.estimatedCostUsd()).toBe(0);
    expect(DEFAULT_MODEL_PRICING['ollama/qwen2.5:7b']?.inputPerMillion).toBe(0);
  });

  it('keeps the detailed ring buffer bounded while totals stay exact', () => {
    const ledger = new TokenLedger(3);
    for (let i = 0; i < 10; i++) {
      ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 1, completionTokens: 0 });
    }
    expect(ledger.entries.length).toBe(3);
    expect(ledger.totals.calls).toBe(10);
    expect(ledger.totals.totalTokens).toBe(10);
  });

  it('estimates cost correctly after records are evicted', () => {
    const ledger = new TokenLedger(1, { m: { inputPerMillion: 1, outputPerMillion: 1 } });
    for (let i = 0; i < 5; i++) {
      ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 100, completionTokens: 100 });
    }
    // 5 calls x 200 tokens = 1000 tokens at 1 USD/M = 0.001 USD, even though
    // only one record survives in the buffer.
    expect(ledger.estimatedCostUsd()).toBeCloseTo(0.001, 9);
  });

  it('round-trips aggregates through JSON', () => {
    const ledger = new TokenLedger();
    ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 10, completionTokens: 5 });

    const restored = new TokenLedger();
    restored.restore(ledger.toJSON());

    expect(restored.totals.calls).toBe(1);
    expect(restored.totals.totalTokens).toBe(15);
    expect(restored.totals.byModel.get('m')).toEqual({ calls: 1, tokens: 15 });
  });

  it('ignores malformed restore payloads', () => {
    const ledger = new TokenLedger();
    ledger.restore({});
    expect(ledger.totals.calls).toBe(0);
    ledger.restore({ calls: 'nope', promptTokens: null });
    expect(ledger.totals.calls).toBe(0);
  });
});

describe('BudgetGuard', () => {
  it('allows everything when unlimited', () => {
    const guard = new BudgetGuard({}, new TokenLedger());
    expect(guard.unlimited).toBe(true);
    expect(guard.check(1).allowed).toBe(true);
  });

  it('stops at a call ceiling', () => {
    const ledger = new TokenLedger();
    const guard = new BudgetGuard({ maxCalls: 1 }, ledger);
    expect(guard.check(10).allowed).toBe(true);
    ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 1, completionTokens: 0 });
    expect(guard.check(10)).toEqual({ allowed: false, reason: 'call-budget' });
  });

  it('stops at a token ceiling', () => {
    const ledger = new TokenLedger();
    const guard = new BudgetGuard({ maxTotalTokens: 100 }, ledger);
    ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 60, completionTokens: 50 });
    expect(guard.check(10)).toEqual({ allowed: false, reason: 'token-budget' });
  });

  it('stops when the per-line rate is exceeded', () => {
    const ledger = new TokenLedger();
    const guard = new BudgetGuard({ maxTokensPerThousandLines: 10 }, ledger);
    ledger.record({ modelId: 'm', tier: 'batch', promptTokens: 100, completionTokens: 100 });
    expect(guard.check(1000)).toEqual({ allowed: false, reason: 'rate-budget' });
    // With enough traffic the same spend is within budget.
    expect(guard.check(100_000).allowed).toBe(true);
  });

  it('is not unlimited when any limit is set', () => {
    expect(new BudgetGuard({ maxCalls: 1 }, new TokenLedger()).unlimited).toBe(false);
  });
});

describe('TokenLedger — eviction and restore', () => {
  const PRICE = { inputPerMillion: 1, outputPerMillion: 2 };

  it('falls back to the aggregate when a model has no records left', () => {
    const ledger = new TokenLedger(1, { other: PRICE, target: PRICE });
    ledger.record({ modelId: 'other', tier: 'batch', promptTokens: 10, completionTokens: 5 });
    ledger.record({ modelId: 'target', tier: 'batch', promptTokens: 100, completionTokens: 50 });

    // Only the newest record survives the ring buffer, but the aggregate keeps
    // the cost estimate monotonic instead of dropping to zero.
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.estimatedCostUsd()).toBeGreaterThan(0);
  });

  it('assumes an even split when a restored ledger has no token totals', () => {
    const ledger = new TokenLedger(10, { target: PRICE });
    ledger.restore({ calls: 1, byModel: { target: { calls: 1, tokens: 100 } } });

    expect(ledger.totals.calls).toBe(1);
    // 50 prompt tokens at 1/M plus 50 completion tokens at 2/M.
    expect(ledger.estimatedCostUsd()).toBeCloseTo(0.00015, 10);
  });

  it('keeps the prompt/completion split across a round-trip', () => {
    // The ledger is persisted by the pipeline snapshot, so a restarted process
    // reports a cost from aggregates alone. Reading the model's *share of the global
    // total* as its completion share prices every restored token as input: for
    // `deepseek-chat` that is 0.27/M against 1.1/M, i.e. a cost under-reported by
    // roughly half on a mixed workload.
    const ledger = new TokenLedger(1000, { 'test/model': PRICE });
    ledger.record({
      modelId: 'test/model',
      tier: 'batch',
      promptTokens: 10,
      completionTokens: 5,
    });
    const before = ledger.estimatedCostUsd();

    const restored = new TokenLedger(1000, { 'test/model': PRICE });
    restored.restore(ledger.toJSON());

    expect(restored.totals.promptTokens).toBe(10);
    expect(restored.totals.completionTokens).toBe(5);
    // 10 at 1/M plus 5 at 2/M = 0.00001 + 0.00001.
    expect(restored.estimatedCostUsd()).toBeCloseTo(0.00002, 12);
    expect(restored.estimatedCostUsd()).toBeCloseTo(before!, 12);
  });

  it('prices a model whose records were evicted from the aggregate mix', () => {
    // Two models and a buffer that only holds the newest record. The evicted model's
    // own mix is gone, but the *global* mix is not, and it is the only defensible
    // estimate: the model's share of the global total is a popularity figure, not a
    // prompt/completion ratio. Both models are 50/50 here, so prorating by the global
    // mix reproduces the true cost exactly while prorating by share does not.
    const ledger = new TokenLedger(1, { small: PRICE, large: PRICE });
    ledger.record({ modelId: 'small', tier: 'batch', promptTokens: 50, completionTokens: 50 });
    for (let i = 0; i < 3; i++) {
      ledger.record({ modelId: 'large', tier: 'batch', promptTokens: 50, completionTokens: 50 });
    }

    // 200 prompt at 1/M plus 200 completion at 2/M = 0.0002 + 0.0004.
    expect(ledger.estimatedCostUsd()).toBeCloseTo(0.0006, 12);
  });

  it('drops stale detailed records when restoring into a live ledger', () => {
    const ledger = new TokenLedger(1000, { 'test/model': PRICE });
    ledger.record({
      modelId: 'test/model',
      tier: 'batch',
      promptTokens: 1000,
      completionTokens: 500,
    });
    expect(ledger.entries).toHaveLength(1);

    // A snapshot imported from another run replaces the aggregates; the detailed
    // records that priced the old run must not survive and outvote the restored
    // totals (they described a ledger that no longer exists).
    ledger.restore({
      calls: 1,
      promptTokens: 10,
      completionTokens: 5,
      byModel: { 'test/model': { calls: 1, tokens: 15 } },
      byTier: { batch: { calls: 1, tokens: 15 } },
    });

    expect(ledger.entries).toHaveLength(0);
    expect(ledger.totals.totalTokens).toBe(15);
    expect(ledger.estimatedCostUsd()).toBeCloseTo(0.00002, 12);
  });

  it('ignores malformed per-model and per-tier aggregates when restoring', () => {
    const ledger = new TokenLedger(1000, { 'test/model': PRICE });
    ledger.restore({
      calls: 2,
      promptTokens: 30,
      completionTokens: 15,
      byModel: {
        'test/model': { calls: 1, tokens: 'not a number' },
        good: { calls: 1, tokens: 5 },
      },
      byTier: { batch: null },
    });

    expect(ledger.totals.totalTokens).toBe(45);
    expect(ledger.totals.byModel.get('test/model')).toBeUndefined();
    expect(ledger.totals.byModel.get('good')).toEqual({ calls: 1, tokens: 5 });
    expect(ledger.totals.byTier.size).toBe(0);
    // `good` is unpriced, so the estimate is unknown rather than NaN.
    expect(ledger.estimatedCostUsd()).toBeNull();
  });

  it('reports null cost when a used model has no price', () => {
    const ledger = new TokenLedger();
    ledger.record({
      modelId: 'unpriced/model',
      tier: 'batch',
      promptTokens: 1,
      completionTokens: 1,
    });
    expect(ledger.estimatedCostUsd()).toBeNull();
  });
});
