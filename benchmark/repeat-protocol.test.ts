import { describe, expect, it } from 'vitest';

import {
  compareSummarised,
  median,
  renderRepeatMarkdown,
  spreadOf,
  summariseRepeats,
  type RepeatRunInput,
  type RepeatSystemInput,
} from './repeat-protocol.js';

/**
 * The repeat protocol turns one sample into an interval.
 *
 * The same commit run twice read HDFS 100.0% and 92.9% and 80.9% against 78.2% on
 * the shared four corpora (docs 56). Sampling is seeded and temperature is pinned,
 * so the spread belongs to the provider — and a single run cannot distinguish a
 * real 0.6pp gain from it. These tests pin the arithmetic that makes a reported
 * delta answerable: median, observed range, and whether a difference clears the
 * observed noise.
 */

function system(
  id: string,
  fta: number,
  perCorpus: ReadonlyArray<[string, number]>,
  tokensPerThousandLines = 0,
): RepeatSystemInput {
  const metrics = (value: number): { fta: number; ga: number; pa: number } => ({
    fta: value,
    ga: value + 0.1,
    pa: value + 0.05,
  });
  return {
    system: id,
    label: id.toUpperCase(),
    family: id.includes('llm') ? 'hybrid' : 'deterministic',
    model: id.includes('llm') ? 'deepseek-chat' : undefined,
    macro: metrics(fta),
    cost: {
      totalTokens: tokensPerThousandLines * 2,
      tokensPerThousandLines,
      usd: tokensPerThousandLines * 0.0005,
    },
    datasets: perCorpus.map(([dataset, value]) => ({
      dataset,
      metrics: metrics(value),
      cost: {
        totalTokens: tokensPerThousandLines,
        tokensPerThousandLines,
        usd: tokensPerThousandLines * 0.0005,
      },
    })),
  };
}

function run(fta: number, hdfs: number, tokens = 0): RepeatRunInput {
  return {
    systems: [
      system(
        'engine',
        0.814,
        [
          ['HDFS', 1.0],
          ['Hadoop', 0.769],
        ],
        0,
      ),
      system(
        'engine+llm',
        fta,
        [
          ['HDFS', hdfs],
          ['Hadoop', 0.724],
        ],
        tokens,
      ),
    ],
  };
}

describe('median', () => {
  it('returns the middle value for an odd count', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middle values for an even count', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('does not mutate its input', () => {
    const values = [5, 1, 3];
    median(values);
    expect(values).toEqual([5, 1, 3]);
  });

  it('refuses an empty sample instead of returning NaN', () => {
    expect(() => median([])).toThrow(/empty/i);
  });
});

describe('spreadOf', () => {
  it('reports median, bounds and half-range', () => {
    const spread = spreadOf([0.777, 0.809, 0.782]);
    expect(spread.median).toBeCloseTo(0.782, 6);
    expect(spread.min).toBe(0.777);
    expect(spread.max).toBe(0.809);
    expect(spread.halfRange).toBeCloseTo(0.016, 6);
    expect(spread.values).toEqual([0.777, 0.809, 0.782]);
  });

  it('has zero spread for identical readings', () => {
    const spread = spreadOf([0.81, 0.81, 0.81]);
    expect(spread.halfRange).toBe(0);
    expect(spread.median).toBe(0.81);
  });
});

describe('summariseRepeats', () => {
  it('takes the median across runs for the macro and each corpus', () => {
    const summary = summariseRepeats([
      run(0.777, 0.929, 12353),
      run(0.809, 1.0, 12969),
      run(0.783, 0.95, 12500),
    ]);
    const hybrid = summary.systems.find((row) => row.system === 'engine+llm')!;
    expect(hybrid.macro.fta.median).toBeCloseTo(0.783, 6);
    expect(hybrid.macro.fta.min).toBe(0.777);
    expect(hybrid.macro.fta.max).toBe(0.809);
    expect(hybrid.macro.fta.halfRange).toBeCloseTo(0.016, 6);
    const hdfs = hybrid.datasets.find((row) => row.dataset === 'HDFS')!;
    expect(hdfs.metrics.fta.median).toBe(0.95);
    expect(hdfs.metrics.fta.min).toBe(0.929);
  });

  it('keeps the deterministic zero-token readings unchanged', () => {
    const summary = summariseRepeats([run(0.777, 0.929), run(0.809, 1.0)]);
    const engine = summary.systems.find((row) => row.system === 'engine')!;
    expect(engine.macro.fta.median).toBe(0.814);
    expect(engine.macro.fta.halfRange).toBe(0);
    expect(engine.cost.tokensPerThousandLines.median).toBe(0);
  });

  it('records the cost spread across runs', () => {
    const summary = summariseRepeats([
      run(0.777, 0.929, 12353),
      run(0.809, 1.0, 12969),
      run(0.783, 0.95, 12500),
    ]);
    const hybrid = summary.systems.find((row) => row.system === 'engine+llm')!;
    expect(hybrid.cost.tokensPerThousandLines.median).toBe(12500);
    expect(hybrid.cost.tokensPerThousandLines.min).toBe(12353);
    expect(hybrid.cost.tokensPerThousandLines.max).toBe(12969);
  });

  it('counts the runs and rejects an empty experiment', () => {
    expect(summariseRepeats([run(0.8, 1.0), run(0.81, 1.0)]).runs).toBe(2);
    expect(() => summariseRepeats([])).toThrow(/at least one/i);
  });

  it('refuses runs that measured different systems', () => {
    const first = run(0.8, 1.0);
    const second: RepeatRunInput = { systems: [first.systems[0]!] };
    expect(() => summariseRepeats([first, second])).toThrow(/systems/i);
  });

  it('refuses runs that measured different corpora', () => {
    const first = run(0.8, 1.0);
    const second = run(0.8, 1.0);
    const broken: RepeatRunInput = {
      systems: second.systems.map((row) => ({
        ...row,
        datasets: row.datasets.filter((dataset) => dataset.dataset !== 'Hadoop'),
      })),
    };
    expect(() => summariseRepeats([first, broken])).toThrow(/datasets/i);
  });

  it('omits a metric that not every run reported', () => {
    const bare = {
      ...run(0.8, 1.0),
    };
    const stripped: RepeatRunInput = {
      systems: bare.systems.map((row) => ({
        ...row,
        macro: { fta: row.macro.fta },
        datasets: row.datasets.map((dataset) => ({
          ...dataset,
          metrics: { fta: dataset.metrics.fta },
        })),
      })),
    };
    const summary = summariseRepeats([run(0.81, 1.0), stripped]);
    const engine = summary.systems[0]!;
    expect(engine.macro.fta.median).toBeCloseTo(0.814, 6);
    expect(engine.macro.ga).toBeUndefined();
  });
});

describe('compareSummarised', () => {
  const summary = summariseRepeats([run(0.777, 0.929), run(0.809, 1.0), run(0.783, 0.95)]);

  it('calls a difference beyond the observed spread', () => {
    const verdict = compareSummarised(summary, 'engine', 'engine+llm', 'fta');
    expect(verdict.deltaPp).toBeCloseTo((0.814 - 0.783) * 100, 6);
    expect(verdict.beyondNoise).toBe(true);
    expect(verdict.noisePp).toBeCloseTo(1.6, 6);
  });

  it('calls a difference inside the spread noise', () => {
    const close = summariseRepeats([run(0.8, 1.0), run(0.816, 1.0), run(0.808, 1.0)]);
    const verdict = compareSummarised(close, 'engine', 'engine+llm', 'fta');
    expect(Math.abs(verdict.deltaPp)).toBeLessThan(verdict.noisePp);
    expect(verdict.beyondNoise).toBe(false);
  });

  it('names the systems it could not find', () => {
    expect(() => compareSummarised(summary, 'engine', 'missing', 'fta')).toThrow(/missing/);
  });
});

describe('renderRepeatMarkdown', () => {
  it('states the runs, the median and the observed range', () => {
    const summary = summariseRepeats([
      run(0.777, 0.929, 12353),
      run(0.809, 1.0, 12969),
      run(0.783, 0.95, 12500),
    ]);
    const md = renderRepeatMarkdown(summary);
    expect(md).toContain('3 runs');
    expect(md).toContain('median');
    expect(md).toContain('77.7');
    expect(md).toContain('80.9');
    expect(md).toContain('engine+llm');
    expect(md).toContain('12,500');
  });

  it('writes the per-corpus rows with their spans', () => {
    const summary = summariseRepeats([run(0.8, 0.9), run(0.8, 1.0)]);
    const md = renderRepeatMarkdown(summary);
    expect(md).toContain('HDFS');
    expect(md).toContain('90.0');
    expect(md).toContain('100.0');
  });
});
