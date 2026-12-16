/**
 * Cost model tests.
 *
 * The reconciliation logic exists because providers report usage inconsistently.
 * Each branch below corresponds to a real provider behaviour: full usage,
 * prompt-only, completion-only, total-only, and no usage at all.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PROMPT_SHARE,
  ZERO_COST,
  estimateCost,
  resolvePricing,
} from '../../src/benchmark/cost.js';
import { DEFAULT_MODEL_PRICING } from '../../src/control/TokenLedger.js';

describe('resolvePricing', () => {
  it('returns undefined when no model is configured', () => {
    expect(resolvePricing(undefined)).toBeUndefined();
  });

  it('finds an exact table key', () => {
    expect(resolvePricing('deepseek/deepseek-chat')).toEqual({
      inputPerMillion: 0.27,
      outputPerMillion: 1.1,
    });
  });

  it('finds a bare model id by provider-qualified suffix', () => {
    expect(resolvePricing('deepseek-chat')).toStrictEqual(
      DEFAULT_MODEL_PRICING['deepseek/deepseek-chat'],
    );
  });

  it('returns undefined for an unknown model', () => {
    expect(resolvePricing('acme/mystery-1')).toBeUndefined();
  });

  it('accepts a custom price table', () => {
    const table = { 'local/qwen': { inputPerMillion: 0, outputPerMillion: 0 } };
    expect(resolvePricing('qwen', table)).toStrictEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
    });
    expect(resolvePricing('deepseek-chat', table)).toBeUndefined();
  });

  it('does not match a partial suffix without the slash', () => {
    expect(resolvePricing('chat')).toBeUndefined();
  });
});

describe('estimateCost', () => {
  it('prices prompt and completion tokens separately when both are known', () => {
    const cost = estimateCost({
      lines: 2000,
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      model: 'deepseek-chat',
    });

    expect(cost.usd).toBeCloseTo(1.37, 10);
    expect(cost.totalTokens).toBe(2_000_000);
    expect(cost.priced).toBe(true);
  });

  it('derives completion tokens from a known total', () => {
    const cost = estimateCost({
      lines: 1000,
      promptTokens: 900,
      totalTokens: 1000,
      model: 'deepseek-chat',
    });

    expect(cost.completionTokens).toBe(100);
    expect(cost.totalTokens).toBe(1000);
  });

  it('derives prompt tokens from a known total', () => {
    const cost = estimateCost({
      lines: 1000,
      completionTokens: 200,
      totalTokens: 1000,
      model: 'deepseek-chat',
    });

    expect(cost.promptTokens).toBe(800);
    expect(cost.totalTokens).toBe(1000);
  });

  it('treats a prompt-only report as prompt == total', () => {
    const cost = estimateCost({ lines: 500, promptTokens: 400, model: 'deepseek-chat' });

    expect(cost.totalTokens).toBe(400);
    expect(cost.completionTokens).toBe(0);
  });

  it('treats a completion-only report as completion == total', () => {
    const cost = estimateCost({ lines: 500, completionTokens: 400, model: 'deepseek-chat' });

    expect(cost.totalTokens).toBe(400);
    expect(cost.promptTokens).toBe(0);
  });

  it('splits an undifferentiated total using the documented prompt share', () => {
    const cost = estimateCost({ lines: 2000, totalTokens: 10_000, model: 'deepseek-chat' });

    expect(cost.promptTokens).toBe(Math.round(10_000 * DEFAULT_PROMPT_SHARE));
    expect(cost.promptTokens + cost.completionTokens).toBe(10_000);
  });

  it('returns a zero, priced breakdown when no usage is supplied', () => {
    const cost = estimateCost({ lines: 2000 });

    expect(cost).toStrictEqual(ZERO_COST);
  });

  it('reports unpriced usage without inventing a cost', () => {
    const cost = estimateCost({ lines: 1000, totalTokens: 5000, model: 'acme/mystery-1' });

    expect(cost.usd).toBe(0);
    expect(cost.priced).toBe(false);
    expect(cost.tokensPerThousandLines).toBe(5000);
  });

  it('normalises tokens and cost to 1,000 lines', () => {
    const cost = estimateCost({
      lines: 2500,
      promptTokens: 250_000,
      completionTokens: 50_000,
      model: 'gpt-4o-mini',
    });

    expect(cost.tokensPerThousandLines).toBe(120_000);
    // 0.25M * 0.15/1M + 0.05M * 0.6/1M = 0.0375 + 0.03
    expect(cost.usd).toBeCloseTo(0.0675, 10);
    expect(cost.usdPerThousandLines).toBeCloseTo(0.027, 10);
  });

  it('avoids division by zero when no lines were scored', () => {
    const cost = estimateCost({ lines: 0, totalTokens: 100, model: 'deepseek-chat' });

    expect(cost.tokensPerThousandLines).toBe(0);
    expect(cost.usdPerThousandLines).toBe(0);
  });

  it('honours a local model priced at zero', () => {
    const cost = estimateCost({
      lines: 1000,
      promptTokens: 1000,
      completionTokens: 1000,
      model: 'ollama/qwen2.5:7b',
    });

    expect(cost.usd).toBe(0);
    expect(cost.priced).toBe(true);
  });

  it('accepts a custom price table through the input', () => {
    const cost = estimateCost({
      lines: 1000,
      promptTokens: 1_000_000,
      completionTokens: 0,
      model: 'build',
      pricingTable: { 'internal/build': { inputPerMillion: 2, outputPerMillion: 4 } },
    });

    expect(cost.usd).toBeCloseTo(2, 10);
  });

  it('uses an exact per-model USD when the run prices more than one model', () => {
    // A cheap extractor plus a strong reflector cannot be priced by a single
    // `model` label: the ledger already split tokens by model and priced each at
    // its own rate. When the caller supplies that exact figure it must win over
    // the single-model approximation, and the run is still marked priced.
    const cost = estimateCost({
      lines: 2000,
      totalTokens: 10_000,
      model: 'deepseek/deepseek-chat+reflect:deepseek/deepseek-reasoner',
      exactUsd: 0.0342,
    });

    expect(cost.usd).toBeCloseTo(0.0342, 10);
    expect(cost.priced).toBe(true);
    expect(cost.usdPerThousandLines).toBeCloseTo(0.0171, 10);
    // Token arithmetic is unchanged: only the price source is overridden.
    expect(cost.totalTokens).toBe(10_000);
    expect(cost.tokensPerThousandLines).toBeCloseTo(5000, 10);
  });

  it('ignores a non-finite exact USD instead of publishing NaN', () => {
    const cost = estimateCost({
      lines: 2000,
      totalTokens: 10_000,
      model: 'deepseek-chat',
      exactUsd: Number.NaN,
    });
    expect(Number.isFinite(cost.usd)).toBe(true);
    // Falls back to the deepseek-chat single-model price: 7500 in + 2500 out.
    expect(cost.usd).toBeCloseTo((7500 / 1_000_000) * 0.27 + (2500 / 1_000_000) * 1.1, 10);
  });
});
