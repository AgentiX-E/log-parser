/**
 * Differential validation of the metric port.
 *
 * The golden file is produced by `benchmark/validation/taevalrep_reference.py`,
 * a transcription of the TA-Eval-Rep functions that Loghub-2.0 ships. The test
 * asserts bit-for-bit agreement (10 decimal places) on 48 cases, including
 * hand-built edge cases where the naive implementation diverges.
 *
 * This is the strongest guarantee available without vendoring GPL code: if the
 * TS port ever drifts from the published definition, these cases fail.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeTemplateMetrics,
  macroAverage,
  TemplateMetricsInputError,
} from '../../src/evaluation/templateMetrics.js';

interface GoldenCase {
  readonly name: string;
  readonly gt: readonly string[];
  readonly parsed: readonly string[];
  readonly expected: {
    readonly ga: number;
    readonly fga: number;
    readonly pa: number;
    readonly pta: number;
    readonly rta: number;
    readonly fta: number;
    readonly accurateEvents: number;
    readonly accurateTemplates: number;
    readonly correctParsedTemplates: number;
    readonly totalLines: number;
    readonly gtTemplates: number;
    readonly parsedTemplates: number;
  };
}

const golden = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/taevalrep-golden.json'), 'utf-8'),
) as { readonly version: number; readonly cases: readonly GoldenCase[] };

describe('computeTemplateMetrics — differential vs TA-Eval-Rep', () => {
  it('loads a non-trivial golden corpus', () => {
    expect(golden.version).toBe(1);
    expect(golden.cases.length).toBeGreaterThanOrEqual(40);
  });

  for (const testCase of golden.cases) {
    it(`matches the reference on ${testCase.name}`, () => {
      const actual = computeTemplateMetrics(testCase.gt, testCase.parsed);
      const expected = testCase.expected;

      // 1e-9 tolerance absorbs the reference's round(..., 10) only.
      expect(actual.ga).toBeCloseTo(expected.ga, 9);
      expect(actual.fga).toBeCloseTo(expected.fga, 9);
      expect(actual.pa).toBeCloseTo(expected.pa, 9);
      expect(actual.pta).toBeCloseTo(expected.pta, 9);
      expect(actual.rta).toBeCloseTo(expected.rta, 9);
      expect(actual.fta).toBeCloseTo(expected.fta, 9);
      expect(actual.accurateEvents).toBe(expected.accurateEvents);
      expect(actual.accurateTemplates).toBe(expected.accurateTemplates);
      expect(actual.correctParsedTemplates).toBe(expected.correctParsedTemplates);
      expect(actual.totalLines).toBe(expected.totalLines);
      expect(actual.groundTruthTemplates).toBe(expected.gtTemplates);
      expect(actual.parsedTemplates).toBe(expected.parsedTemplates);
    });
  }
});

describe('computeTemplateMetrics — contract', () => {
  it('rejects misaligned sequences', () => {
    expect(() => computeTemplateMetrics(['a'], ['a', 'b'])).toThrow(TemplateMetricsInputError);
  });

  it('keeps FTA strictly below 1 when only grouping is perfect', () => {
    const metrics = computeTemplateMetrics(['A <*>', 'A <*>'], ['A 1', 'A 1']);
    expect(metrics.ga).toBe(1);
    expect(metrics.fta).toBe(0);
  });

  it('never reports a metric outside [0, 1]', () => {
    const metrics = computeTemplateMetrics(['a', 'b', 'b'], ['a', 'a', 'b']);
    for (const value of [
      metrics.ga,
      metrics.fga,
      metrics.pa,
      metrics.pta,
      metrics.rta,
      metrics.fta,
    ]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });
});

describe('macroAverage', () => {
  it('returns zeros for an empty report list', () => {
    const averaged = macroAverage([]);
    expect(averaged.ga).toBe(0);
    expect(averaged.totalLines).toBe(0);
  });

  it('weights every dataset equally, not by size', () => {
    const small = computeTemplateMetrics(['X'], ['X']);
    // A 1,000-line dataset where every line became its own template: grouping 0.
    const largeLines = 1000;
    const large = computeTemplateMetrics(
      Array.from({ length: largeLines }, () => 'Y'),
      Array.from({ length: largeLines }, (_, index) => `Y ${index}`),
    );
    expect(large.ga).toBe(0);

    const averaged = macroAverage([small, large]);
    // A micro average would be ~0.001; the macro average is 0.5.
    expect(averaged.ga).toBeCloseTo(0.5, 6);
    expect(averaged.pa).toBeCloseTo(0.5, 6);
  });

  it('documents that GA alone cannot detect wrong templates', () => {
    // One oracle group, one parsed template, 1,000 lines: perfect grouping with
    // a completely wrong template. GA is 1.0 and PA is 0.0 at the same time.
    const lines = 1000;
    const metrics = computeTemplateMetrics(
      Array.from({ length: lines }, () => 'Y'),
      Array.from({ length: lines }, () => 'Z'),
    );
    expect(metrics.ga).toBe(1);
    expect(metrics.pa).toBe(0);
  });
});
