/**
 * Leaderboard tests.
 *
 * A leaderboard is a claim, so the properties tested here are the ones that make
 * claims falsifiable: deterministic ordering, an explicit ranking key, honest
 * handling of unpriced runs, and a gap-to-SOTA block that never silently rounds a
 * deficit into a win.
 */
import { describe, it, expect } from 'vitest';
import {
  formatDelta,
  formatPercent,
  formatTokens,
  formatUsd,
  gapToSota,
  rankSystems,
  renderDatasetMatrixMarkdown,
  renderLeaderboardMarkdown,
  datasetCoverage,
} from '../../src/benchmark/leaderboard.js';
import { estimateCost } from '../../src/benchmark/cost.js';
import type { TemplateMetrics } from '../../src/evaluation/templateMetrics.js';
import type { SystemResult, SystemFamily } from '../../src/benchmark/types.js';

function metrics(overrides: Partial<TemplateMetrics> = {}): TemplateMetrics {
  return {
    ga: 0.9,
    fga: 0.9,
    pa: 0.5,
    pta: 0.6,
    rta: 0.6,
    fta: 0.6,
    accurateEvents: 90,
    accurateTemplates: 6,
    correctParsedTemplates: 6,
    totalLines: 100,
    groundTruthTemplates: 10,
    parsedTemplates: 10,
    ...overrides,
  };
}

function system(
  id: string,
  overrides: {
    readonly label?: string;
    readonly family?: SystemFamily;
    readonly model?: string;
    readonly fta?: number;
    readonly tokens?: number;
    readonly datasets?: SystemResult['datasets'];
    readonly failures?: SystemResult['failures'];
  } = {},
): SystemResult {
  return {
    system: id,
    label: overrides.label ?? id,
    family: overrides.family ?? 'deterministic',
    model: overrides.model,
    macro: metrics(overrides.fta === undefined ? {} : { fta: overrides.fta }),
    cost: estimateCost({
      lines: 2000,
      totalTokens: overrides.tokens ?? 0,
      model: overrides.model,
    }),
    elapsedMs: 1500,
    datasets: overrides.datasets ?? [],
    failures: overrides.failures ?? [],
  };
}

describe('formatters', () => {
  it('formats percentages with one decimal', () => {
    expect(formatPercent(0.98765)).toBe('98.8%');
    expect(formatPercent(0)).toBe('0.0%');
  });

  it('marks missing percentages as n/a', () => {
    expect(formatPercent(null)).toBe('n/a');
    expect(formatPercent(undefined)).toBe('n/a');
    expect(formatPercent(Number.NaN)).toBe('n/a');
  });

  it('renders near-zero deltas as a tilde', () => {
    expect(formatDelta(0.0001)).toBe('~');
    expect(formatDelta(-0.0001)).toBe('~');
  });

  it('signs non-trivial deltas in percentage points', () => {
    expect(formatDelta(0.063)).toBe('+6.3pp');
    expect(formatDelta(-0.063)).toBe('-6.3pp');
  });

  it('marks missing deltas as n/a', () => {
    expect(formatDelta(null)).toBe('n/a');
    expect(formatDelta(Number.NaN)).toBe('n/a');
  });

  it('formats USD with sub-cent precision only when needed', () => {
    expect(formatUsd(0)).toBe('$0');
    expect(formatUsd(0.00012)).toBe('$0.00012');
    expect(formatUsd(0.123456)).toBe('$0.1235');
  });

  it('marks missing USD as n/a', () => {
    expect(formatUsd(null)).toBe('n/a');
    expect(formatUsd(Number.NaN)).toBe('n/a');
  });

  it('groups token counts', () => {
    expect(formatTokens(1234.6)).toBe('1,235');
    expect(formatTokens(null)).toBe('n/a');
  });
});

describe('rankSystems', () => {
  it('ranks by template F1', () => {
    const ranked = rankSystems([
      system('low', { fta: 0.5 }),
      system('high', { fta: 0.9 }),
      system('mid', { fta: 0.7 }),
    ]);

    expect(ranked.map((entry) => entry.system)).toStrictEqual(['high', 'mid', 'low']);
  });

  it('breaks ties by cost, then by id', () => {
    const ranked = rankSystems([
      system('b-free', { fta: 0.8 }),
      system('a-cheap', { fta: 0.8, tokens: 100, model: 'deepseek-chat' }),
      system('c-expensive', { fta: 0.8, tokens: 900, model: 'deepseek-chat' }),
    ]);

    expect(ranked.map((entry) => entry.system)).toStrictEqual(['b-free', 'a-cheap', 'c-expensive']);
  });

  it('does not mutate the input array', () => {
    const input = [system('one', { fta: 0.1 }), system('two', { fta: 0.2 })];
    rankSystems(input);

    expect(input.map((entry) => entry.system)).toStrictEqual(['one', 'two']);
  });
});

describe('gapToSota', () => {
  it('reports signed gaps per metric', () => {
    const gap = gapToSota(system('ours', { fta: 0.9 }), {
      system: 'LILAC',
      source: 'paper',
      ga: 0.8,
      pa: 0.7,
    });

    expect(gap.ga).toBeCloseTo(0.1, 10);
    expect(gap.pa).toBeCloseTo(-0.2, 10);
    expect(gap.fta).toBeNull();
  });

  it('reports every metric as null when the reference has none', () => {
    const gap = gapToSota(system('ours'), { system: 'x', source: 'y' });

    expect(gap).toStrictEqual({ system: 'x', source: 'y', ga: null, pa: null, fta: null });
  });
});

describe('renderLeaderboardMarkdown', () => {
  it('renders a ranked table with every metric and cost column', () => {
    const markdown = renderLeaderboardMarkdown(
      [
        system('drain', { label: 'Drain', fta: 0.5 }),
        system('ours', {
          label: 'log-parser',
          family: 'hybrid',
          fta: 0.7,
          tokens: 200_000,
          model: 'deepseek-chat',
        }),
      ],
      { title: 'Loghub-2.0', baselineId: 'drain' },
    );

    expect(markdown).toContain('## Loghub-2.0');
    expect(markdown).toContain('| 1 | log-parser |');
    expect(markdown).toContain('| 2 | Drain |');
    expect(markdown).toContain('+20.0pp');
    expect(markdown).toContain('100,000');
    expect(markdown).toContain('$0.0478');
  });

  it('omits the delta column when no baseline is given', () => {
    const markdown = renderLeaderboardMarkdown([system('only')], { baselineId: null });

    expect(markdown).toContain('| 1 | only | deterministic | — |');
    expect(markdown).not.toContain('+0.0pp');
  });

  it('reports unpriced runs as n/a instead of a fake zero cost', () => {
    const markdown = renderLeaderboardMarkdown([
      system('mystery', { fta: 0.4, tokens: 10_000, model: 'acme/mystery-1' }),
    ]);

    expect(markdown).toContain('| n/a |');
  });

  it('renders the gap-to-SOTA block with a verdict per system', () => {
    const markdown = renderLeaderboardMarkdown(
      [system('ours', { fta: 0.92, label: 'log-parser' }), system('theirs', { fta: 0.5 })],
      { sota: { system: 'LILAC', source: 'arXiv:2404.11018', ga: 0.9, pa: 0.5, fta: 0.9 } },
    );

    expect(markdown).toContain('### Gap to SOTA — LILAC');
    expect(markdown).toContain('Reference: arXiv:2404.11018');
    expect(markdown).toContain('| log-parser | ~ | ~ | +2.0pp | ahead |');
    expect(markdown).toContain('| behind |');
  });

  it('marks systems without a comparable metric as unavailable', () => {
    const markdown = renderLeaderboardMarkdown([system('ours')], {
      sota: { system: 'X', source: 'y' },
    });

    expect(markdown).toContain('| unavailable |');
  });

  it('appends the footnote when provided', () => {
    const markdown = renderLeaderboardMarkdown([system('ours')], {
      note: '_Scored with TA-Eval-Rep._',
    });

    expect(markdown).toContain('_Scored with TA-Eval-Rep._');
  });
});

describe('renderDatasetMatrixMarkdown', () => {
  const datasets = (name: string, fta: number): SystemResult['datasets'] => [
    {
      dataset: name,
      category: 'Distributed',
      metrics: metrics({ fta }),
      cost: estimateCost({ lines: 2000 }),
      elapsedMs: 10,
    },
  ];

  it('renders one row per dataset sorted by name, plus a macro row', () => {
    const markdown = renderDatasetMatrixMarkdown([
      system('a', {
        label: 'A',
        fta: 0.8,
        datasets: [...datasets('Zookeeper', 0.9), ...datasets('HDFS', 0.7)],
      }),
      system('b', { label: 'B', fta: 0.6, datasets: datasets('HDFS', 0.5) }),
    ]);

    expect(markdown).toContain('| Dataset | A | B |');
    const hdfs = markdown.indexOf('| HDFS |');
    const zookeeper = markdown.indexOf('| Zookeeper |');
    expect(hdfs).toBeGreaterThan(-1);
    expect(zookeeper).toBeGreaterThan(hdfs);
    expect(markdown).toContain('| HDFS | 70.0% | 50.0% |');
    expect(markdown).toContain('| Zookeeper | 90.0% | — |');
    expect(markdown).toContain('| **Macro** | 80.0% | 60.0% |');
  });

  it('supports a metric other than FTA', () => {
    const markdown = renderDatasetMatrixMarkdown(
      [system('a', { label: 'A', datasets: datasets('HDFS', 0.7) })],
      'ga',
    );

    expect(markdown).toContain('### Per-dataset GA');
    expect(markdown).toContain('| HDFS | 90.0% |');
  });

  it('returns nothing when there are no results', () => {
    expect(renderDatasetMatrixMarkdown([])).toBe('');
  });
});

describe('dataset coverage', () => {
  it('counts completed and intended datasets', () => {
    expect(
      datasetCoverage(
        system('a', {
          failures: [{ dataset: 'BGL', reason: 'boom' }],
        }),
      ),
    ).toEqual({ covered: 0, total: 1 });
  });

  it('leaves the table untouched when every system completed', () => {
    const markdown = renderLeaderboardMarkdown([system('a'), system('b')]);
    expect(markdown).not.toContain('Coverage');
    expect(markdown).not.toContain('Incomplete runs');
  });

  it('adds a coverage column and names the failures when a system did not finish', () => {
    // The exact defect this exists for: a system that crashed on the hard corpus
    // was ranked on the easier five, so its macro looked comparable when it was not.
    const markdown = renderLeaderboardMarkdown([
      system('ours', {
        label: 'log-parser (hybrid)',
        family: 'hybrid',
        fta: 0.438,
        datasets: [],
        failures: [{ dataset: 'BGL', reason: 'Cannot read properties of undefined' }],
      }),
      system('engine', { label: 'engine', fta: 0.469 }),
    ]);

    expect(markdown).toContain('| Coverage |');
    expect(markdown).toContain('| 0/1 |');
    expect(markdown).toContain(
      'log-parser (hybrid): 0/1 — BGL (Cannot read properties of undefined)',
    );
  });
});
