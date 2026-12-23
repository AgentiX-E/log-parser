/**
 * The masking ablation and the published benchmark must be one harness.
 *
 * `docs/evaluation.md` says the ablation scores through the same abstraction the
 * published number uses. That was a claim, not an assertion: the ablation script builds
 * its own pipeline and the two paths can drift (a rule added to one, not the other, or a
 * different Drain config selected). The ablation's `full` variant carries the answer:
 * it must reproduce the `engine` row of `deterministic.json` on every corpus and in the
 * macro average, for all six metrics.
 *
 * Zero tokens. Fails loudly with the corpus and metric that drifted.
 *
 * Usage:
 *   npx tsx benchmark/verify-masking.ts \
 *     --ablation benchmark/results/masking-ablation.json \
 *     --deterministic benchmark/results/deterministic.json
 */

import { readFile } from 'node:fs/promises';

export const MASKING_METRICS = ['ga', 'fga', 'pa', 'pta', 'rta', 'fta'] as const;
export type MaskingMetric = (typeof MASKING_METRICS)[number];
type MetricRow = Readonly<Record<MaskingMetric, number>>;

/** The subset of `masking-ablation.json` this gate reads. */
export interface MaskingArtefact {
  readonly results: readonly {
    readonly dataset: string;
    readonly variant: string;
    readonly metrics: MetricRow;
  }[];
}

/** The subset of `deterministic.json` this gate reads. */
export interface DeterministicArtefact {
  readonly systems: readonly {
    readonly system: string;
    readonly macro: MetricRow;
    readonly datasets: readonly {
      readonly dataset: string;
      readonly metrics: MetricRow;
    }[];
  }[];
}

const TOLERANCE = 1e-9;

function differs(left: number, right: number): boolean {
  return Math.abs(left - right) > TOLERANCE;
}

const pct = (value: number): string => `${(value * 100).toFixed(4)}%`;

/**
 * Compare the ablation's `full` variant against the engine row of the deterministic
 * artefact. Returns one message per disagreement; an empty list means agreement.
 */
export function compareMaskingFull(
  ablation: MaskingArtefact,
  deterministic: DeterministicArtefact,
): string[] {
  const failures: string[] = [];
  const engine = deterministic.systems.find((row) => row.system === 'engine');
  if (engine === undefined) {
    return ['deterministic artefact has no "engine" row'];
  }

  const full = new Map<string, MetricRow>();
  for (const entry of ablation.results) {
    if (entry.variant !== 'full') continue;
    if (full.has(entry.dataset)) {
      failures.push(`masking ablation has duplicate "full" rows for ${entry.dataset}`);
    }
    full.set(entry.dataset, entry.metrics);
  }

  const engineDatasets = new Set(engine.datasets.map((row) => row.dataset));
  for (const dataset of full.keys()) {
    if (!engineDatasets.has(dataset)) {
      failures.push(`masking ablation has "full" for ${dataset}, which the engine does not report`);
    }
  }

  for (const row of engine.datasets) {
    const measured = full.get(row.dataset);
    if (measured === undefined) {
      failures.push(`masking ablation is missing "full" for ${row.dataset}`);
      continue;
    }
    for (const metric of MASKING_METRICS) {
      if (differs(measured[metric], row.metrics[metric])) {
        failures.push(
          `${row.dataset} ${metric}: ablation "full" reads ${pct(measured[metric])}, engine reads ${pct(row.metrics[metric])}`,
        );
      }
    }
  }

  if (failures.length > 0) return failures;

  for (const metric of MASKING_METRICS) {
    const mean =
      engine.datasets.reduce((sum, row) => sum + full.get(row.dataset)![metric], 0) /
      engine.datasets.length;
    if (differs(mean, engine.macro[metric])) {
      failures.push(
        `macro ${metric}: ablation "full" mean reads ${pct(mean)}, engine reports ${pct(engine.macro[metric])}`,
      );
    }
  }
  return failures;
}

function flag(argv: readonly string[], name: string, fallback: string): string {
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const ablationPath = flag(argv, '--ablation', 'benchmark/results/masking-ablation.json');
  const deterministicPath = flag(argv, '--deterministic', 'benchmark/results/deterministic.json');
  const ablation = JSON.parse(await readFile(ablationPath, 'utf8')) as MaskingArtefact;
  const deterministic = JSON.parse(
    await readFile(deterministicPath, 'utf8'),
  ) as DeterministicArtefact;
  const failures = compareMaskingFull(ablation, deterministic);
  for (const failure of failures) console.error(`::error::${failure}`);
  if (failures.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `masking ablation "full" reproduces the engine on ${deterministic.systems.find((s) => s.system === 'engine')!.datasets.length} corpora and all six macro metrics`,
  );
}

if (process.argv[1]?.endsWith('verify-masking.ts') === true) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
