/**
 * The repeat protocol: turn one run into an interval.
 *
 * Sampling in this harness is deterministic (`EntropyDppSampler` uses a seeded
 * index hash) and every provider call pins `temperature: 0`, yet the same commit
 * run twice read HDFS 100.0% and 92.9%, and 80.9% against 78.2% on the shared four
 * corpora (docs 56). The spread belongs to the provider — mixture-of-experts
 * routing and batch composition do not promise an identical distribution for an
 * identical input — and it means a single run cannot tell a real sub-3pp gain from
 * noise.
 *
 * This module is the arithmetic that makes a delta answerable: run the suite N
 * times, report the median and the observed half-range per metric and per corpus,
 * and call a difference "beyond noise" only when it clears the larger of the two
 * observed spans. It is deliberately pure: the CLI in `repeat.ts` gathers the runs
 * and this file decides what they mean.
 */

/** The metrics the protocol summarises, in published order. */
export const REPEAT_METRICS = ['ga', 'pa', 'pta', 'rta', 'fta'] as const;

/** One metric the protocol summarises. */
export type RepeatMetric = (typeof REPEAT_METRICS)[number];

/** Metric values as any consistent run artefact carries them. */
export interface RepeatMetricRow {
  readonly fta: number;
  readonly ga?: number;
  readonly pa?: number;
  readonly pta?: number;
  readonly rta?: number;
}

/** Cost figures one run reports for a system or a corpus. */
export interface RepeatCostRow {
  readonly totalTokens: number;
  readonly tokensPerThousandLines: number;
  readonly usd: number;
}

/** One corpus inside one run. */
export interface RepeatDatasetInput {
  readonly dataset: string;
  readonly metrics: RepeatMetricRow;
  readonly cost: RepeatCostRow;
}

/** One system inside one run — the part of `SystemResult` this module reads. */
export interface RepeatSystemInput {
  readonly system: string;
  readonly label: string;
  readonly family: string;
  readonly model?: string;
  readonly macro: RepeatMetricRow;
  readonly cost: RepeatCostRow;
  readonly datasets: readonly RepeatDatasetInput[];
}

/** One complete run of the benchmark suite. */
export interface RepeatRunInput {
  readonly systems: readonly RepeatSystemInput[];
}

/** Distribution of one metric across runs. */
export interface MetricSpread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  /** Half the observed range: the symmetric noise band of a single reading. */
  readonly halfRange: number;
  /** The readings, in run order, so a report can be audited against its artefact. */
  readonly values: readonly number[];
}

/** Cost distribution across runs. */
export interface CostSummary {
  readonly tokensPerThousandLines: MetricSpread;
  readonly usd: MetricSpread;
}

/**
 * Per-metric spreads of one row. FTA is always present: every published run
 * reports it, and a summary without it answers no question.
 */
export interface MetricSpreadRow {
  readonly ga?: MetricSpread;
  readonly pa?: MetricSpread;
  readonly pta?: MetricSpread;
  readonly rta?: MetricSpread;
  readonly fta: MetricSpread;
}

/** One corpus in the summarised experiment. */
export interface RepeatDatasetSummary {
  readonly dataset: string;
  readonly metrics: MetricSpreadRow;
}

/** One system in the summarised experiment. */
export interface RepeatSystemSummary {
  readonly system: string;
  readonly label: string;
  readonly family: string;
  readonly model?: string;
  readonly macro: MetricSpreadRow;
  readonly cost: CostSummary;
  readonly datasets: readonly RepeatDatasetSummary[];
}

/** The summarised experiment. */
export interface RepeatSummary {
  readonly runs: number;
  readonly systems: readonly RepeatSystemSummary[];
}

/** Result of comparing two systems' median on one metric. */
export interface RepeatComparison {
  readonly deltaPp: number;
  readonly noisePp: number;
  readonly beyondNoise: boolean;
}

/**
 * Median of a non-empty sample. An empty sample is a programming error, not a
 * reading of zero, so it throws rather than returning `NaN`.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median of an empty sample');
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Median, bounds and half-range of a non-empty sample. */
export function spreadOf(values: readonly number[]): MetricSpread {
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted[sorted.length - 1]!;
  return {
    median: median(values),
    min,
    max,
    halfRange: (max - min) / 2,
    values: [...values],
  };
}

function assertSameRuns(runs: readonly RepeatRunInput[]): void {
  if (runs.length === 0) throw new Error('the repeat protocol needs at least one run');
  const reference = runs[0]!;
  const referenceSystems = reference.systems.map((row) => row.system).join(',');
  for (const run of runs.slice(1)) {
    const systems = run.systems.map((row) => row.system).join(',');
    if (systems !== referenceSystems) {
      throw new Error(`runs measured different systems: [${referenceSystems}] vs [${systems}]`);
    }
    for (const row of run.systems) {
      const expected = reference.systems.find((candidate) => candidate.system === row.system)!;
      const referenceDatasets = expected.datasets.map((dataset) => dataset.dataset).join(',');
      const datasets = row.datasets.map((dataset) => dataset.dataset).join(',');
      if (datasets !== referenceDatasets) {
        throw new Error(
          `runs measured different datasets for ${row.system}: ` +
            `[${referenceDatasets}] vs [${datasets}]`,
        );
      }
    }
  }
}

function spreadAcross<T>(
  runs: readonly RepeatRunInput[],
  read: (run: RepeatRunInput) => T | undefined,
  metric: (value: T) => number | undefined,
): MetricSpread | undefined {
  const values: number[] = [];
  for (const run of runs) {
    const row = read(run);
    const value = row === undefined ? undefined : metric(row);
    if (value === undefined) return undefined;
    values.push(value);
  }
  return spreadOf(values);
}

/**
 * Summarise N runs of the same suite.
 *
 * Every run must carry the same systems and the same corpora: averaging over
 * different sets silently changes the macro average without changing the label.
 * A metric that any run did not report is omitted rather than imputed.
 */
export function summariseRepeats(runs: readonly RepeatRunInput[]): RepeatSummary {
  assertSameRuns(runs);
  const reference = runs[0]!;

  const systems: RepeatSystemSummary[] = reference.systems.map((first) => {
    const metrics: Partial<Record<RepeatMetric, MetricSpread>> = {};
    for (const metric of REPEAT_METRICS) {
      const spread = spreadAcross(
        runs,
        (run) => run.systems.find((row) => row.system === first.system)?.macro,
        (row) => row[metric],
      );
      if (spread !== undefined) metrics[metric] = spread;
    }
    if (metrics.fta === undefined) {
      throw new Error(`run artefact is missing FTA for ${first.system}`);
    }
    const macro = { ...metrics, fta: metrics.fta } as MetricSpreadRow;

    const datasets: RepeatDatasetSummary[] = first.datasets.map((firstDataset) => {
      const datasetMetrics: Partial<Record<RepeatMetric, MetricSpread>> = {};
      for (const metric of REPEAT_METRICS) {
        const spread = spreadAcross(
          runs,
          (run) =>
            run.systems
              .find((row) => row.system === first.system)
              ?.datasets.find((dataset) => dataset.dataset === firstDataset.dataset)?.metrics,
          (row) => row[metric],
        );
        if (spread !== undefined) datasetMetrics[metric] = spread;
      }
      if (datasetMetrics.fta === undefined) {
        throw new Error(`run artefact is missing FTA for ${first.system}/${firstDataset.dataset}`);
      }
      return {
        dataset: firstDataset.dataset,
        metrics: { ...datasetMetrics, fta: datasetMetrics.fta } as MetricSpreadRow,
      };
    });

    const tokens = spreadAcross(
      runs,
      (run) => run.systems.find((row) => row.system === first.system)?.cost,
      (row) => row.tokensPerThousandLines,
    )!;
    const usd = spreadAcross(
      runs,
      (run) => run.systems.find((row) => row.system === first.system)?.cost,
      (row) => row.usd,
    )!;

    const summary: RepeatSystemSummary = {
      system: first.system,
      label: first.label,
      family: first.family,
      ...(first.model === undefined ? {} : { model: first.model }),
      macro,
      cost: { tokensPerThousandLines: tokens, usd },
      datasets,
    };
    return summary;
  });

  return { runs: runs.length, systems };
}

/**
 * Compare two systems' medians on one metric against the observed noise.
 *
 * The noise band is the larger half-range of the two systems' own runs: if either
 * system moved by that much between identical runs, a difference smaller than it
 * is not distinguishable from the provider's variance.
 */
export function compareSummarised(
  summary: RepeatSummary,
  leftSystem: string,
  rightSystem: string,
  metric: RepeatMetric = 'fta',
): RepeatComparison {
  const left = summary.systems.find((row) => row.system === leftSystem);
  if (left === undefined) throw new Error(`unknown system: ${leftSystem}`);
  const right = summary.systems.find((row) => row.system === rightSystem);
  if (right === undefined) throw new Error(`unknown system: ${rightSystem}`);
  const leftSpread = (left.macro as Readonly<Partial<Record<RepeatMetric, MetricSpread>>>)[metric];
  const rightSpread = (right.macro as Readonly<Partial<Record<RepeatMetric, MetricSpread>>>)[
    metric
  ];
  if (leftSpread === undefined || rightSpread === undefined) {
    throw new Error(`metric ${metric} was not reported for both systems`);
  }
  const deltaPp = (leftSpread.median - rightSpread.median) * 100;
  const noisePp = Math.max(leftSpread.halfRange, rightSpread.halfRange) * 100;
  return { deltaPp, noisePp, beyondNoise: Math.abs(deltaPp) > noisePp };
}

function percent(spread: MetricSpread): string {
  const show = (value: number): string => (value * 100).toFixed(1);
  return `${show(spread.median)} [${show(spread.min)}–${show(spread.max)}]`;
}

function metricCell(metrics: MetricSpreadRow, metric: RepeatMetric): string {
  const spread = (metrics as Readonly<Partial<Record<RepeatMetric, MetricSpread>>>)[metric];
  return spread === undefined ? '—' : percent(spread);
}

/** Render the summary as the Markdown report a run publishes. */
export function renderRepeatMarkdown(summary: RepeatSummary): string {
  const lines: string[] = [
    `# Repeat protocol — ${summary.runs} runs`,
    '',
    '_Each cell is the median across runs with the observed range in brackets. A difference ' +
      'smaller than the larger half-range of the two systems is inside the noise band._',
    '',
    '| System | GA median [range] | PA median [range] | PTA | RTA | FTA median [range] | tok/1k median |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const row of summary.systems) {
    lines.push(
      `| ${row.system} | ${metricCell(row.macro, 'ga')} | ${metricCell(row.macro, 'pa')} | ` +
        `${metricCell(row.macro, 'pta')} | ${metricCell(row.macro, 'rta')} | ` +
        `${metricCell(row.macro, 'fta')} | ${Math.round(row.cost.tokensPerThousandLines.median).toLocaleString('en-US')} |`,
    );
  }

  lines.push('', '## Per corpus — FTA median [range]', '');
  const datasets = summary.systems[0]?.datasets.map((row) => row.dataset) ?? [];
  lines.push(`| Corpus | ${summary.systems.map((row) => row.system).join(' | ')} |`);
  lines.push(`| --- | ${summary.systems.map(() => '---:').join(' | ')} |`);
  for (const dataset of datasets) {
    const cells = summary.systems.map((row) => {
      const spread = row.datasets.find((candidate) => candidate.dataset === dataset)?.metrics.fta;
      return spread === undefined ? '—' : percent(spread);
    });
    lines.push(`| ${dataset} | ${cells.join(' | ')} |`);
  }
  return `${lines.join('\n')}\n`;
}
