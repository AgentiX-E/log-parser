import { describe, expect, it } from 'vitest';

import { compareMaskingFull } from './verify-masking.js';

const METRICS = { ga: 1, fga: 1, pa: 1, pta: 1, rta: 1, fta: 1 };

function deterministic(fta: number, corpusFta: number) {
  return {
    systems: [
      {
        system: 'engine',
        macro: { ...METRICS, fta },
        datasets: [{ dataset: 'Mac', metrics: { ...METRICS, fta: corpusFta } }],
      },
    ],
  };
}

function ablation(corpusFta: number, extra: readonly string[] = []) {
  return {
    results: [
      { dataset: 'Mac', variant: 'full', metrics: { ...METRICS, fta: corpusFta } },
      ...extra.map((dataset) => ({
        dataset,
        variant: 'full',
        metrics: { ...METRICS, fta: 1 },
      })),
    ],
  };
}

describe('masking ablation vs deterministic engine', () => {
  it('passes when the full variant reproduces the published engine per corpus and in the macro', () => {
    expect(compareMaskingFull(ablation(0.9684), deterministic(0.9684, 0.9684))).toEqual([]);
  });

  it('reports the corpus and metric when the full variant drifts', () => {
    const failures = compareMaskingFull(ablation(0.9), deterministic(0.9916, 0.9684));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('Mac');
    expect(failures[0]).toContain('fta');
  });

  it('rejects a missing corpus or an engine row that is absent', () => {
    const missing = compareMaskingFull({ results: [] }, deterministic(0.9916, 0.9684));
    expect(missing.join(' ')).toMatch(/missing/);
    const noEngine = compareMaskingFull(ablation(0.9684), { systems: [] });
    expect(noEngine.join(' ')).toMatch(/engine/);
  });

  it('rejects a macro that does not equal the mean of its corpora', () => {
    const failures = compareMaskingFull(ablation(0.9684), deterministic(0.9, 0.9684));
    expect(failures.join(' ')).toContain('macro');
  });
});
