/**
 * Benchmark suite runner.
 *
 * Scoring is delegated to {@link computeTemplateMetrics}, the single TA-Eval-Rep
 * conformant implementation in this repository, so that a number produced here
 * means exactly the same thing as a number quoted from the literature.
 *
 * Failure policy: one broken dataset must not abort a 16-dataset run. The
 * failure is recorded on the system result and the macro average is taken over
 * the datasets that completed, which keeps a partially green CI run informative.
 */

import { computeTemplateMetrics, macroAverage } from '../evaluation/templateMetrics.js';
import type { TemplateMetrics } from '../evaluation/templateMetrics.js';
import type { ModelPricing } from '../control/TokenLedger.js';
import { estimateCost } from './cost.js';
import type { CostBreakdown } from './cost.js';
import type {
  BenchmarkCorpus,
  BenchmarkSystem,
  DatasetFailure,
  DatasetResult,
  SystemResult,
} from './types.js';

/** Thrown when a system returns a template count that does not match its input. */
export class BenchmarkAlignmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BenchmarkAlignmentError';
  }
}

/** Progress notification emitted after each dataset finishes. */
export interface SuiteProgress {
  readonly system: string;
  readonly dataset: string;
  readonly result?: DatasetResult;
  readonly failure?: DatasetFailure;
}

/** Options for {@link runSuite}. */
export interface SuiteOptions {
  /** Monotonic-ish clock used for timing; injectable for tests. */
  readonly clock?: () => number;
  /** Called after each dataset, for progress output. */
  readonly onProgress?: (progress: SuiteProgress) => void;
  /** Price table override used for cost estimation. */
  readonly pricingTable?: Readonly<Record<string, ModelPricing>>;
}

/** Outcome of a full suite run. */
export interface SuiteResult {
  readonly results: readonly SystemResult[];
  /** Dataset names in execution order. */
  readonly datasets: readonly string[];
}

const EMPTY_METRICS = computeTemplateMetrics([], []);

/**
 * Run every system over every dataset and aggregate the results.
 *
 * @param systems - Systems under test.
 * @param datasets - Datasets to score on.
 * @param options - Clock injection, progress hook and price overrides.
 */
export async function runSuite(
  systems: readonly BenchmarkSystem[],
  datasets: readonly BenchmarkCorpus[],
  options: SuiteOptions = {},
): Promise<SuiteResult> {
  const clock = options.clock ?? ((): number => Date.now());
  const results: SystemResult[] = [];

  for (const system of systems) {
    const perDataset: DatasetResult[] = [];
    const failures: DatasetFailure[] = [];
    let elapsedMs = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    // For a two-model run (cheap extractor + strong reflector) the single
    // `model` label is not a price key, so the macro cannot re-price from it.
    // Sum the exact per-dataset ledger USD instead — but only when *every*
    // scored dataset supplied one, otherwise a missing dataset would silently
    // under-count the run's cost.
    let exactUsdTotal = 0;
    let exactUsdDatasets = 0;

    for (const dataset of datasets) {
      const startedAt = clock();
      try {
        const run = await system.run(dataset);
        if (run.templates.length !== dataset.lines.length) {
          throw new BenchmarkAlignmentError(
            `${system.id}/${dataset.name}: ${run.templates.length} templates for ${dataset.lines.length} lines`,
          );
        }

        const datasetElapsed = clock() - startedAt;
        elapsedMs += datasetElapsed;

        const metrics = computeTemplateMetrics(dataset.oracle, run.templates);
        const cost = estimateCost({
          lines: dataset.lines.length,
          ...run.usage,
          model: system.model,
          pricingTable: options.pricingTable,
        });

        promptTokens += cost.promptTokens;
        completionTokens += cost.completionTokens;
        totalTokens += cost.totalTokens;
        if (run.usage?.exactUsd !== undefined && Number.isFinite(run.usage.exactUsd)) {
          exactUsdTotal += run.usage.exactUsd;
          exactUsdDatasets += 1;
        }

        const result: DatasetResult = {
          dataset: dataset.name,
          category: dataset.category,
          metrics,
          cost,
          elapsedMs: datasetElapsed,
        };
        perDataset.push(result);
        options.onProgress?.({ system: system.id, dataset: dataset.name, result });
      } catch (error) {
        elapsedMs += clock() - startedAt;
        const failure: DatasetFailure = {
          dataset: dataset.name,
          reason: error instanceof Error ? error.message : String(error),
        };
        failures.push(failure);
        options.onProgress?.({ system: system.id, dataset: dataset.name, failure });
      }
    }

    const totalLines = perDataset.reduce((sum, result) => sum + result.metrics.totalLines, 0);

    results.push({
      system: system.id,
      label: system.label,
      family: system.family,
      model: system.model,
      macro: macroOf(perDataset),
      cost: aggregateCost(
        { promptTokens, completionTokens, totalTokens },
        totalLines,
        system,
        options,
        // Only every dataset carrying an exact figure makes the sum authoritative.
        exactUsdDatasets === perDataset.length && perDataset.length > 0 ? exactUsdTotal : undefined,
      ),
      elapsedMs,
      datasets: perDataset,
      failures,
    });
  }

  return { results, datasets: datasets.map((dataset) => dataset.name) };
}

function macroOf(perDataset: readonly DatasetResult[]): TemplateMetrics {
  return perDataset.length === 0
    ? EMPTY_METRICS
    : macroAverage(perDataset.map((result) => result.metrics));
}

function aggregateCost(
  tokens: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
  },
  lines: number,
  system: BenchmarkSystem,
  options: SuiteOptions,
  exactUsd?: number,
): CostBreakdown {
  return estimateCost({
    lines,
    promptTokens: tokens.promptTokens,
    completionTokens: tokens.completionTokens,
    totalTokens: tokens.totalTokens,
    model: system.model,
    pricingTable: options.pricingTable,
    exactUsd,
  });
}
