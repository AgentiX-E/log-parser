import { describe, expect, it } from 'vitest';

import { CHART_METRICS, CONFIGURED_CHART_TITLE, MAX_TITLE_CHARS, chartPathFor } from './charts.js';

describe('chartPathFor', () => {
  it('keeps the bare path for template F1, so published links keep working', () => {
    expect(chartPathFor('benchmark/results/deterministic.svg', 'fta')).toBe(
      'benchmark/results/deterministic.svg',
    );
  });

  it('writes the other columns as siblings instead of overwriting F1', () => {
    expect(chartPathFor('benchmark/results/deterministic.svg', 'ga')).toBe(
      'benchmark/results/deterministic.ga.svg',
    );
    expect(chartPathFor('benchmark/results/deterministic.svg', 'pa')).toBe(
      'benchmark/results/deterministic.pa.svg',
    );
  });

  it('adds the extension when the caller named a base without one', () => {
    expect(chartPathFor('chart', 'pa')).toBe('chart.pa.svg');
  });

  it('does not treat an interior ".svg" as the extension', () => {
    expect(chartPathFor('out/dir.svg/chart.svg', 'ga')).toBe('out/dir.svg/chart.ga.svg');
  });
});

describe('CHART_METRICS', () => {
  it('plots every published column exactly once', () => {
    expect([...CHART_METRICS].sort()).toEqual(['fta', 'ga', 'pa']);
  });

  it('has a heading for every chart and names the metric in it', () => {
    for (const metric of CHART_METRICS) {
      expect(CONFIGURED_CHART_TITLE[metric]).toContain(`(${metric.toUpperCase()})`);
    }
  });

  it('keeps every heading short enough to clear the legend', () => {
    for (const metric of CHART_METRICS) {
      expect(CONFIGURED_CHART_TITLE[metric].length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
    }
  });
});
