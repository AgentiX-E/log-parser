/**
 * Suite runner tests.
 *
 * The runner is the only place where a benchmark number is produced, so these
 * tests pin the three properties a reader relies on: scoring goes through the
 * conformant metric implementation, a broken dataset does not poison the run, and
 * cost is aggregated over exactly the lines that were scored.
 */
import { describe, it, expect } from 'vitest';
import { BenchmarkAlignmentError, runSuite } from '../../src/benchmark/runSuite.js';
import type { SuiteProgress } from '../../src/benchmark/runSuite.js';
import type { BenchmarkCorpus, BenchmarkSystem } from '../../src/benchmark/types.js';

const CORPUS: readonly BenchmarkCorpus[] = [
  {
    name: 'Alpha',
    category: 'Distributed',
    lines: ['a x 1', 'a x 2', 'b y 3'],
    oracle: ['a x <*>', 'a x <*>', 'b y <*>'],
  },
  {
    name: 'Beta',
    category: 'Server',
    lines: ['c z 4', 'c z 5'],
    oracle: ['c z <*>', 'c z <*>'],
  },
];

/** A system that emits one fixed template per line, optionally per dataset. */
function fixedSystem(
  id: string,
  templates: readonly string[],
  extra: Partial<BenchmarkSystem> = {},
): BenchmarkSystem {
  return {
    id,
    label: id.toUpperCase(),
    family: 'deterministic',
    run: () => ({ templates }),
    ...extra,
  };
}

describe('runSuite', () => {
  it('scores a perfect parse as 100% on every metric', async () => {
    const suite = await runSuite(
      [
        {
          id: 'oracle',
          label: 'Oracle',
          family: 'deterministic',
          run: (corpus) => ({ templates: corpus.oracle }),
        },
      ],
      CORPUS,
    );

    const result = suite.results[0]!;
    expect(result.macro).toMatchObject({ ga: 1, fga: 1, pa: 1, pta: 1, rta: 1, fta: 1 });
    expect(result.failures).toStrictEqual([]);
    expect(suite.datasets).toStrictEqual(['Alpha', 'Beta']);
  });

  it('records a partial parse honestly rather than rounding it up', async () => {
    const suite = await runSuite([fixedSystem('one-bucket', ['<*>', '<*>', '<*>'])], [CORPUS[0]!]);

    const metrics = suite.results[0]!.macro;
    // One parsed bucket for three lines belonging to two oracle templates.
    expect(metrics.ga).toBe(0);
    expect(metrics.pa).toBe(0);
    expect(metrics.parsedTemplates).toBe(1);
  });

  it('keeps the dataset order given by the caller', async () => {
    const suite = await runSuite(
      [
        {
          id: 'oracle',
          label: 'Oracle',
          family: 'deterministic',
          run: (corpus) => ({ templates: corpus.oracle }),
        },
      ],
      [CORPUS[1]!, CORPUS[0]!],
    );

    expect(suite.datasets).toStrictEqual(['Beta', 'Alpha']);
    expect(suite.results[0]!.datasets.map((entry) => entry.dataset)).toStrictEqual([
      'Beta',
      'Alpha',
    ]);
  });

  it('records a misaligned result as a failure and continues', async () => {
    const suite = await runSuite([fixedSystem('short', ['<*>'])], CORPUS);

    const result = suite.results[0]!;
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0]!.dataset).toBe('Alpha');
    expect(result.failures[0]!.reason).toContain('1 templates for 3 lines');
    expect(result.datasets).toStrictEqual([]);
    expect(result.macro.fta).toBe(0);
  });

  it('records a thrown error as a failure with its message', async () => {
    const suite = await runSuite(
      [
        {
          id: 'boom',
          label: 'Boom',
          family: 'llm',
          model: 'deepseek-chat',
          run: () => {
            throw new Error('provider offline');
          },
        },
      ],
      CORPUS,
    );

    expect(suite.results[0]!.failures.map((failure) => failure.reason)).toStrictEqual([
      'provider offline',
      'provider offline',
    ]);
  });

  it('stringifies non-Error rejections', async () => {
    const suite = await runSuite(
      [
        {
          id: 'odd',
          label: 'Odd',
          family: 'llm',
          run: () => Promise.reject('nope'),
        },
      ],
      [CORPUS[0]!],
    );

    expect(suite.results[0]!.failures[0]!.reason).toBe('nope');
  });

  it('averages only the datasets that completed', async () => {
    let calls = 0;
    const suite = await runSuite(
      [
        {
          id: 'flaky',
          label: 'Flaky',
          family: 'hybrid',
          run: (corpus) => {
            calls += 1;
            if (corpus.name === 'Beta') throw new Error('timeout');
            return { templates: corpus.oracle };
          },
        },
      ],
      CORPUS,
    );

    expect(calls).toBe(2);
    expect(suite.results[0]!.datasets).toHaveLength(1);
    expect(suite.results[0]!.macro.fta).toBe(1);
  });

  it('sums usage across datasets and normalises to the scored line count', async () => {
    const suite = await runSuite(
      [
        {
          id: 'paid',
          label: 'Paid',
          family: 'hybrid',
          model: 'deepseek-chat',
          run: (corpus) => ({
            templates: corpus.oracle,
            usage: { promptTokens: 800, completionTokens: 200 },
          }),
        },
      ],
      CORPUS,
    );

    const cost = suite.results[0]!.cost;
    // 2 datasets * 1,000 tokens over 5 scored lines.
    expect(cost.totalTokens).toBe(2000);
    expect(cost.tokensPerThousandLines).toBe(400_000);
    expect(cost.priced).toBe(true);
    expect(cost.usd).toBeGreaterThan(0);
  });

  it('reports zero cost for a deterministic system', async () => {
    const suite = await runSuite([fixedSystem('free', ['<*>', '<*>', '<*>'])], [CORPUS[0]!]);

    expect(suite.results[0]!.cost).toStrictEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      usd: 0,
      tokensPerThousandLines: 0,
      usdPerThousandLines: 0,
      priced: true,
    });
  });

  it('measures elapsed time with the injected clock', async () => {
    let tick = 0;
    const suite = await runSuite([fixedSystem('timed', ['<*>', '<*>', '<*>'])], [CORPUS[0]!], {
      clock: () => {
        tick += 7;
        return tick;
      },
    });

    expect(suite.results[0]!.elapsedMs).toBe(7);
    expect(suite.results[0]!.datasets[0]!.elapsedMs).toBe(7);
  });

  it('times failures as well', async () => {
    let tick = 0;
    const suite = await runSuite(
      [
        {
          id: 'slow-fail',
          label: 'Slow fail',
          family: 'llm',
          run: () => {
            throw new Error('boom');
          },
        },
      ],
      [CORPUS[0]!],
      {
        clock: () => {
          tick += 3;
          return tick;
        },
      },
    );

    expect(suite.results[0]!.elapsedMs).toBe(3);
  });

  it('emits progress for successes and failures alike', async () => {
    const events: SuiteProgress[] = [];
    await runSuite(
      [
        fixedSystem('ok', ['<*>', '<*>', '<*>']),
        {
          id: 'broken',
          label: 'Broken',
          family: 'llm',
          run: () => Promise.reject(new Error('down')),
        },
      ],
      [CORPUS[0]!],
      { onProgress: (progress) => events.push(progress) },
    );

    expect(events).toHaveLength(2);
    expect(events[0]!.result?.dataset).toBe('Alpha');
    expect(events[1]!.failure?.reason).toBe('down');
  });

  it('returns an empty suite when there is nothing to run', async () => {
    const suite = await runSuite([], CORPUS);

    expect(suite.results).toStrictEqual([]);
    expect(suite.datasets).toStrictEqual(['Alpha', 'Beta']);
  });

  it('yields zeroed metrics when a system has no completed dataset', async () => {
    const suite = await runSuite([fixedSystem('x', [])], []);

    expect(suite.results[0]!.macro.totalLines).toBe(0);
    expect(suite.results[0]!.cost.totalTokens).toBe(0);
  });

  it('preserves family and model metadata for the leaderboard', async () => {
    const suite = await runSuite(
      [
        {
          id: 'hybrid',
          label: 'Hybrid engine',
          family: 'hybrid',
          model: 'deepseek-reasoner',
          run: (corpus) => ({ templates: corpus.oracle }),
        },
      ],
      [CORPUS[1]!],
    );

    expect(suite.results[0]).toMatchObject({
      system: 'hybrid',
      label: 'Hybrid engine',
      family: 'hybrid',
      model: 'deepseek-reasoner',
    });
  });

  it('exposes the alignment error type for callers that need it', () => {
    expect(new BenchmarkAlignmentError('x').name).toBe('BenchmarkAlignmentError');
  });

  it('sums exact per-model USD across datasets when the model label is a two-model pair', async () => {
    // A cheap-extract + strong-repair run is labelled with both models, which is
    // not a pricing key. Each dataset carries its exact ledger USD; the macro cost
    // must sum those, not re-price the combined label into $0 / unpriced.
    const suite = await runSuite(
      [
        {
          id: 'strong',
          label: 'Strong reflection',
          family: 'hybrid',
          model: 'deepseek/deepseek-chat+reflect:deepseek/deepseek-reasoner',
          run: () => ({
            templates: ['a x <*>', 'a x <*>', 'b y <*>'],
            usage: { totalTokens: 1000, exactUsd: 0.01 },
          }),
        },
      ],
      [CORPUS[0]!],
    );

    const cost = suite.results[0]!.cost;
    expect(cost.usd).toBeCloseTo(0.01, 12);
    expect(cost.priced).toBe(true);
  });

  it('does not mark a run priced when only some datasets carry exact USD', async () => {
    const suite = await runSuite(
      [
        {
          id: 'partial',
          label: 'Partial',
          family: 'hybrid',
          model: 'acme/unknown-pair',
          run: (corpus) => ({
            templates: corpus.oracle,
            usage:
              corpus.name === 'Alpha'
                ? { totalTokens: 1000, exactUsd: 0.01 }
                : { totalTokens: 1000 },
          }),
        },
      ],
      CORPUS,
    );

    // No complete exact series and no price key: stay unpriced rather than
    // publishing a number that silently ignored one dataset's spend.
    expect(suite.results[0]!.cost.priced).toBe(false);
  });
});
