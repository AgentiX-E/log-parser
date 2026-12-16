import { describe, expect, it } from 'vitest';

import {
  MAX_EXACT_SIGN_FLIP,
  bootstrapInterval,
  exactSignFlipPValue,
  pairedComparison,
  renderPairedBootstrapMarkdown,
} from './paired-bootstrap.js';

describe('exactSignFlipPValue', () => {
  it('returns 1 when every paired delta is zero', () => {
    expect(exactSignFlipPValue([0, 0, 0])).toBe(1);
  });

  it('counts both all-positive and all-negative assignments on uniform deltas', () => {
    // 3 corpora, all +0.05: only the two assignments with |mean| = 0.05 are as
    // extreme as the observation, so the two-sided p-value is 2/8.
    expect(exactSignFlipPValue([0.05, 0.05, 0.05])).toBeCloseTo(0.25, 12);
    expect(exactSignFlipPValue([0.05, 0.05, 0.05, 0.05])).toBeCloseTo(2 / 16, 12);
  });

  it('counts every assignment at least as extreme as a mixed observation', () => {
    // [0.10, -0.09, 0.08] has observed mean 0.03. Six of the eight sign
    // assignments reach |mean| >= 0.03: +++ (0.09), +-+ (0.09), +-- (0.0367),
    // -++ (-0.0367), -+- (-0.09), --- (-0.03). So p = 6/8 = 0.75.
    expect(exactSignFlipPValue([0.1, -0.09, 0.08])).toBeCloseTo(0.75, 12);
  });

  it('rejects empty input and samples wider than the exact bound', () => {
    expect(() => exactSignFlipPValue([])).toThrow(/at least one/);
    const tooMany = Array.from({ length: MAX_EXACT_SIGN_FLIP + 1 }, () => 0.01);
    expect(() => exactSignFlipPValue(tooMany)).toThrow(/at most/);
  });
});

describe('bootstrapInterval', () => {
  it('returns a degenerate interval and the observed mean for constant deltas', () => {
    const result = bootstrapInterval([0.05, 0.05, 0.05], { iterations: 200, seed: 7 });
    expect(result.observed).toBeCloseTo(0.05, 12);
    expect(result.ciLow).toBeCloseTo(0.05, 12);
    expect(result.ciHigh).toBeCloseTo(0.05, 12);
    expect(result.observations).toBe(3);
    expect(result.iterations).toBe(200);
    expect(result.seed).toBe(7);
  });

  it('is deterministic for a fixed seed and changes with a different seed', () => {
    const deltas = [0.11, -0.02, 0.07, 0.03, -0.05, 0.09];
    const first = bootstrapInterval(deltas, { iterations: 500, seed: 42 });
    const again = bootstrapInterval(deltas, { iterations: 500, seed: 42 });
    const other = bootstrapInterval(deltas, { iterations: 500, seed: 43 });
    expect(again).toEqual(first);
    expect(other).not.toEqual(first);
  });

  it('keeps the observed mean inside a sane percentile interval', () => {
    const deltas = [0.12, -0.03, 0.08, 0.05, 0.02, -0.01, 0.09, 0.04];
    const result = bootstrapInterval(deltas, { iterations: 2000, seed: 20261217 });
    expect(result.ciLow).toBeLessThanOrEqual(result.observed);
    expect(result.ciHigh).toBeGreaterThanOrEqual(result.observed);
    expect(result.ciLow).toBeLessThan(result.ciHigh);
    // Every resample mean must lie between the smallest and largest observation
    // means, so the interval cannot be wider than the data range.
    expect(result.ciLow).toBeGreaterThanOrEqual(-0.03 - 1e-12);
    expect(result.ciHigh).toBeLessThanOrEqual(0.12 + 1e-12);
  });

  it('uses the default iteration and seed values when options are omitted', () => {
    const result = bootstrapInterval([0.02, 0.04, 0.06], { iterations: 50, seed: 9 });
    expect(result.alpha).toBe(0.05);
    const defaults = bootstrapInterval([0.02, 0.04, 0.06]);
    expect(defaults.iterations).toBe(10_000);
    expect(defaults.seed).toBe(20261217);
  });

  it('rejects empty input and invalid option values', () => {
    expect(() => bootstrapInterval([])).toThrow(/at least one/);
    expect(() => bootstrapInterval([0.1], { iterations: 0 })).toThrow(/iterations/);
    expect(() => bootstrapInterval([0.1], { iterations: 1.5 })).toThrow(/iterations/);
    expect(() => bootstrapInterval([0.1], { alpha: 0 })).toThrow(/alpha/);
    expect(() => bootstrapInterval([0.1], { alpha: 1 })).toThrow(/alpha/);
  });
});

describe('pairedComparison', () => {
  it('reports both metrics with the corpus count', () => {
    const rows = [
      { ftaDelta: 0.1, paDelta: 0.02 },
      { ftaDelta: 0.05, paDelta: -0.01 },
      { ftaDelta: 0.08, paDelta: 0.03 },
    ];
    const result = pairedComparison(rows, { iterations: 300, seed: 11 });
    expect(result.corpora).toBe(3);
    expect(result.fta.observed).toBeCloseTo((0.1 + 0.05 + 0.08) / 3, 12);
    expect(result.pa.observed).toBeCloseTo((0.02 - 0.01 + 0.03) / 3, 12);
  });

  it('rejects an empty paired set', () => {
    expect(() => pairedComparison([])).toThrow(/at least one/);
  });
});

describe('renderPairedBootstrapMarkdown', () => {
  it('renders both comparisons with signed pp, confidence intervals and p-values', () => {
    const report = {
      varparser: pairedComparison(
        [
          { ftaDelta: 0.1, paDelta: 0.02 },
          { ftaDelta: 0.05, paDelta: -0.01 },
          { ftaDelta: 0.08, paDelta: 0.03 },
        ],
        { iterations: 300, seed: 11 },
      ),
      scope: pairedComparison(
        [
          { ftaDelta: 0.03, paDelta: 0.01 },
          { ftaDelta: 0.04, paDelta: -0.02 },
          { ftaDelta: 0.05, paDelta: 0.01 },
          { ftaDelta: 0.06, paDelta: 0.02 },
        ],
        { iterations: 300, seed: 11 },
      ),
    };
    const md = renderPairedBootstrapMarkdown(report);
    expect(md).toContain(
      '| Comparison | Corpora | Metric | Observed | 95% CI | p (exact sign-flip) |',
    );
    expect(md).toContain('VarParser');
    expect(md).toContain('SCOPE');
    expect(md).toContain('FTA');
    expect(md).toContain('PA');
    expect(md).toMatch(/\+7\.67pp/);
    expect(md).toContain('VarParser | 3 | FTA');
    expect(md).toContain('pp]');
  });
});
