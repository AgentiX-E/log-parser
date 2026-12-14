/**
 * A perfect answer must not score below no answer.
 *
 * The control plane installs a model's template only through a gate: post-processing
 * repairs, per-cluster adoption, a widening check. Those stages are code, and code
 * that rewrites a correct answer is indistinguishable from code that rewrites a wrong
 * one — until a *perfect* model is put through it.
 *
 * `engine+oracle` is that model: it answers with the corpus's own annotation, so the
 * pipeline sees the best answer that exists for every cluster, and everything else —
 * partitioning, sampling, packing, repair, adoption, review — runs exactly as shipped.
 * Whatever the run scores is the **ceiling** of the model-driven path. If that ceiling
 * is below the deterministic engine, the gate is refusing or rewriting answers it
 * should have installed, and no model can help.
 *
 * That is not hypothetical. The repair stage used to erase `<*>:<*>` to `<*>` and
 * `uid=<*>` to `<*>`; the ceiling measured **64.6% FTA against the engine's 81.4%**,
 * i.e. the model path could not beat no model at all, and nothing in the suite said so
 * (docs 55). This check is what says so, on every push, for zero tokens.
 *
 * Usage:
 *   npx tsx benchmark/verify-ceiling.ts --json benchmark/results/ceiling.json
 */

import { readFile } from 'node:fs/promises';

/** The metrics the gate compares. A perfect answer may not lose on any of them. */
export const CEILING_METRICS = ['ga', 'pa', 'pta', 'rta', 'fta'] as const;

/** One metric the gate compares. */
export type CeilingMetric = (typeof CEILING_METRICS)[number];

/** Display name per metric, so a failure names what it measured. */
const METRIC_LABEL: Readonly<Record<CeilingMetric, string>> = {
  ga: 'GA',
  pa: 'PA',
  pta: 'PTA',
  rta: 'RTA',
  fta: 'FTA',
};

/** Metrics, all optional but FTA: a fixture that predates this may carry only FTA. */
type MetricRow = { readonly fta: number } & Partial<Record<Exclude<CeilingMetric, 'fta'>, number>>;

/** One corpus's row, as much of it as the ceiling needs. */
export interface CeilingCorpusRow {
  readonly dataset: string;
  readonly metrics: MetricRow;
}

/** One system's row, as much of it as the ceiling needs. */
export interface CeilingSystemRow {
  readonly system: string;
  readonly macro: MetricRow;
  readonly datasets: readonly CeilingCorpusRow[];
}

/** The artefact `loghub-benchmark.ts --out` writes. */
export interface CeilingArtefact {
  readonly systems: readonly CeilingSystemRow[];
}

/** What the comparison found: the macro comparison, and one line per failure. */
export interface CeilingVerdict {
  readonly ceiling: CeilingSystemRow;
  readonly engine: CeilingSystemRow;
  /** Macro FTA difference in percentage points, ceiling minus engine. */
  readonly deltaPp: number;
  readonly failures: readonly string[];
}

const TOLERANCE = 1e-9;

/**
 * Compare the ceiling against the engine, per corpus and in the macro average.
 *
 * Both are reported because they fail differently: a macro average hides one corpus,
 * and the defect this exists for took HDFS from 100% to 43% while the average stayed
 * above Proxifier's. A gate that only read the average would have missed it.
 *
 * All five metrics are compared, not FTA alone. The two defects this gate found were
 * invisible in FTA — on HPC and Android a perfect answer scored *higher* FTA while
 * parsing and grouping came out worse than the engine, because a broad answer was
 * adopted over a narrower event (docs 56). A gate is only as wide as the question it
 * asks.
 */
export function compareCeiling(artefact: CeilingArtefact): CeilingVerdict {
  const engine = artefact.systems.find((row) => row.system === 'engine');
  const ceiling = artefact.systems.find((row) => row.system === 'engine+oracle');
  if (engine === undefined || ceiling === undefined) {
    throw new Error(
      `the artefact must carry both "engine" and "engine+oracle"; found ` +
        `${artefact.systems.map((row) => row.system).join(', ') || '(nothing)'}`,
    );
  }

  const failures: string[] = [];
  const percent = (value: number): string => (value * 100).toFixed(2);

  for (const metric of CEILING_METRICS) {
    const before = engine.macro[metric];
    const after = ceiling.macro[metric];
    if (before === undefined || after === undefined) continue;
    if (after + TOLERANCE < before) {
      failures.push(
        `macro ${METRIC_LABEL[metric]} ceiling ${percent(after)}% is below the engine's ` +
          `${percent(before)}%`,
      );
    }
  }

  const byDataset = new Map(engine.datasets.map((row) => [row.dataset, row.metrics]));
  for (const row of ceiling.datasets) {
    const baseline = byDataset.get(row.dataset);
    if (baseline === undefined) {
      failures.push(`${row.dataset}: engine row is missing, so the ceiling cannot be compared`);
      continue;
    }
    for (const metric of CEILING_METRICS) {
      const before = baseline[metric];
      const after = row.metrics[metric];
      if (before === undefined || after === undefined) continue;
      if (after + TOLERANCE < before) {
        failures.push(
          `${row.dataset}: ${METRIC_LABEL[metric]} ceiling ${percent(after)}% is below the ` +
            `engine's ${percent(before)}%`,
        );
      }
    }
  }

  return {
    ceiling,
    engine,
    deltaPp: (ceiling.macro.fta - engine.macro.fta) * 100,
    failures,
  };
}

/** One line a human can read: the three macro metrics, ceiling against engine. */
export function describeCeiling(verdict: CeilingVerdict): string {
  const percent = (value: number | undefined): string =>
    value === undefined ? 'n/a' : (value * 100).toFixed(2);
  const sign = verdict.deltaPp >= 0 ? '+' : '';
  return (
    `ceiling: oracle FTA ${percent(verdict.ceiling.macro.fta)}% vs engine ` +
    `${percent(verdict.engine.macro.fta)}% (${sign}${verdict.deltaPp.toFixed(2)}pp), ` +
    `GA ${percent(verdict.ceiling.macro.ga)}% vs ${percent(verdict.engine.macro.ga)}%, ` +
    `PA ${percent(verdict.ceiling.macro.pa)}% vs ${percent(verdict.engine.macro.pa)}%`
  );
}

async function main(): Promise<void> {
  const flag = process.argv.indexOf('--json');
  const path = (flag >= 0 ? process.argv[flag + 1] : undefined) ?? 'benchmark/results/ceiling.json';
  const artefact = JSON.parse(await readFile(path, 'utf8')) as CeilingArtefact;
  const verdict = compareCeiling(artefact);

  console.log(describeCeiling(verdict));
  if (verdict.failures.length > 0) {
    for (const failure of verdict.failures) console.error(`  ✗ ${failure}`);
    throw new Error(
      `the control plane scores below the engine on ${verdict.failures.length} comparison(s): ` +
        `a model answer that is right by construction is being rewritten or refused`,
    );
  }
  console.log(`ceiling holds on all ${verdict.ceiling.datasets.length} corpora`);
}

if (process.argv[1]?.endsWith('verify-ceiling.ts') === true) {
  await main();
}
