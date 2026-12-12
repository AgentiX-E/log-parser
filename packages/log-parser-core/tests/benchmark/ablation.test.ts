/**
 * Ablation tests.
 *
 * The table decides whether code gets deleted, so the verdict vocabulary is part
 * of the contract: `removable` may only appear when disabling a feature left the
 * score flat, and a regression must never be rendered as an improvement.
 */
import { describe, it, expect } from 'vitest';
import {
  ablationVariantFrom,
  computeAblationDeltas,
  renderAblationMarkdown,
  sortByImpact,
} from '../../src/benchmark/ablation.js';
import { estimateCost } from '../../src/benchmark/cost.js';
import type { AblationVariant } from '../../src/benchmark/ablation.js';
import type { TemplateMetrics } from '../../src/evaluation/templateMetrics.js';
import type { SystemResult } from '../../src/benchmark/types.js';

function metrics(fta: number, pa = 0.5, ga = 0.9): TemplateMetrics {
  return {
    ga,
    fga: ga,
    pa,
    pta: pa,
    rta: pa,
    fta,
    accurateEvents: 0,
    accurateTemplates: 0,
    correctParsedTemplates: 0,
    totalLines: 100,
    groundTruthTemplates: 10,
    parsedTemplates: 10,
  };
}

function variant(
  id: string,
  fta: number,
  disabled: readonly string[],
  tokens = 0,
): AblationVariant {
  return {
    id,
    label: id,
    disabled,
    metrics: metrics(fta),
    cost: estimateCost({ lines: 2000, totalTokens: tokens, model: 'deepseek-chat' }),
  };
}

describe('ablationVariantFrom', () => {
  it('projects a system result onto a variant', () => {
    const result: SystemResult = {
      system: 'full',
      label: 'Full',
      family: 'hybrid',
      model: 'deepseek-chat',
      macro: metrics(0.8),
      cost: estimateCost({ lines: 2000 }),
      elapsedMs: 1,
      datasets: [],
      failures: [],
    };

    expect(ablationVariantFrom(result, [])).toMatchObject({
      id: 'full',
      label: 'Full',
      disabled: [],
      metrics: result.macro,
      cost: result.cost,
    });
  });
});

describe('computeAblationDeltas', () => {
  it('puts the full system first with zero deltas', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [
      variant('no-cache', 0.7, ['cache']),
    ]);

    expect(rows[0]).toStrictEqual({
      id: 'full',
      label: 'full',
      disabled: [],
      ga: 0,
      pa: 0,
      fta: 0,
      usdPerThousandLines: 0,
      tokensPerThousandLines: 0,
    });
  });

  it('measures each variant against the full system', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [
      variant('no-cache', 0.75, ['cache'], 100_000),
    ]);

    expect(rows[1]!.fta).toBeCloseTo(-0.05, 10);
    expect(rows[1]!.tokensPerThousandLines).toBe(50_000);
  });

  it('ignores a variant whose id equals the baseline id', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [variant('full', 0.2, ['x'])]);

    expect(rows).toHaveLength(1);
  });

  it('produces an empty table for a single variant', () => {
    expect(computeAblationDeltas(variant('full', 0.8, []), [])).toHaveLength(1);
  });
});

describe('sortByImpact', () => {
  it('keeps the reference first and orders the rest by absolute FTA impact', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [
      variant('small', 0.79, ['a']),
      variant('large', 0.6, ['b']),
      variant('medium', 0.7, ['c']),
    ]);

    expect(sortByImpact(rows).map((row) => row.id)).toStrictEqual([
      'full',
      'large',
      'medium',
      'small',
    ]);
  });

  it('breaks ties by id', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [
      variant('zeta', 0.7, ['z']),
      variant('alpha', 0.7, ['a']),
    ]);

    expect(sortByImpact(rows).map((row) => row.id)).toStrictEqual(['full', 'alpha', 'zeta']);
  });

  it('does not mutate the input', () => {
    const rows = computeAblationDeltas(variant('full', 0.8, []), [variant('b', 0.5, ['b'])]);
    sortByImpact(rows);

    expect(rows.map((row) => row.id)).toStrictEqual(['full', 'b']);
  });

  it('handles an empty table', () => {
    expect(sortByImpact([])).toStrictEqual([]);
  });
});

describe('renderAblationMarkdown', () => {
  it('labels the full system as the reference', () => {
    const markdown = renderAblationMarkdown(computeAblationDeltas(variant('full', 0.8, []), []));

    expect(markdown).toContain(
      '| Variant | Disabled | ΔGA | ΔPA | ΔFTA | Δtok/1k | Δ$/1k | Verdict |',
    );
    expect(markdown).toContain('| reference |');
    expect(markdown).toContain('| — |');
  });

  it('calls a feature helpful when removing it lowers FTA', () => {
    const markdown = renderAblationMarkdown(
      computeAblationDeltas(variant('full', 0.8, []), [variant('no-cache', 0.7, ['cache'])]),
    );

    expect(markdown).toContain('helps (+10.0pp)');
    expect(markdown).toContain('-10.0pp');
  });

  it('calls a feature harmful when removing it raises FTA', () => {
    const markdown = renderAblationMarkdown(
      computeAblationDeltas(variant('full', 0.8, []), [variant('no-cache', 0.9, ['cache'])]),
    );

    expect(markdown).toContain('hurts (-10.0pp)');
  });

  it('sanctions removal when the score does not move', () => {
    const markdown = renderAblationMarkdown(
      computeAblationDeltas(variant('full', 0.8, []), [variant('no-cache', 0.8, ['cache'])]),
    );

    expect(markdown).toContain('removable');
  });

  it('appends a footnote and custom title', () => {
    const markdown = renderAblationMarkdown(computeAblationDeltas(variant('full', 0.8, []), []), {
      title: 'Ablation — 16 datasets',
      note: '_DeepSeek disabled._',
    });

    expect(markdown).toContain('## Ablation — 16 datasets');
    expect(markdown).toContain('_DeepSeek disabled._');
  });
});
