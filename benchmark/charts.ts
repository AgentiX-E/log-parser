/**
 * Which accuracy columns get their own chart, and where each chart is written.
 *
 * The leaderboard is ranked on three metrics that do not agree with each other:
 * Drain groups better than UniParser and parses worse, so a page that plots F1
 * alone answers only the question F1 asks. Every published column therefore gets
 * a chart, from the same measured artefact, and the footnote travels with it.
 *
 * Kept apart from the CLI so the naming rule is testable without running a
 * sixteen-corpus benchmark.
 */

import type { ChartMetric } from '@agentix-e/log-parser-core';

/** The columns plotted, in the order the report shows them. */
export const CHART_METRICS: readonly ChartMetric[] = ['fta', 'ga', 'pa'];

/**
 * Heading for each chart.
 *
 * Kept short on purpose: the renderer places the legend in the top-right corner of
 * a fixed-width canvas, and a heading long enough to reach it draws two texts on
 * top of each other. The corpus set and the run date belong to the page or the
 * footnote, not to every chart.
 */
export const CONFIGURED_CHART_TITLE: Readonly<Record<ChartMetric, string>> = {
  fta: 'Accuracy versus token cost — template F1 (FTA)',
  ga: 'Accuracy versus token cost — grouping accuracy (GA)',
  pa: 'Accuracy versus token cost — parsing accuracy (PA)',
};

/** Longest heading that still clears the legend on the default canvas. */
export const MAX_TITLE_CHARS = 60;

/**
 * Path of the chart for `metric`, derived from the path the caller asked for.
 *
 * F1 keeps the bare name it has always had, so an existing reader or workflow
 * that links to `deterministic.svg` still lands on a chart; the other columns are
 * siblings (`deterministic.ga.svg`) rather than overwriting it.
 */
export function chartPathFor(basePath: string, metric: ChartMetric): string {
  if (metric === 'fta') return basePath;
  const stem = basePath.endsWith('.svg') ? basePath.slice(0, -'.svg'.length) : basePath;
  return `${stem}.${metric}.svg`;
}
