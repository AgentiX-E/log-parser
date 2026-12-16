/**
 * Export one predicted template per input line for independent evaluation.
 *
 * The TypeScript metric implementation is validated against a clean-room
 * transcription on golden fixtures, but that cannot rule out a shared misreading
 * of the official evaluator. `benchmark/validation/official_recompute.py` scores
 * this export with the official Loghub-2.0 TA-Eval-Rep code instead, so a
 * journal reviewer has two independent implementations agreeing on every corpus.
 *
 * Zero tokens: the deterministic engine runs locally; no model is called.
 *
 * Usage:
 *   npx tsx benchmark/export-predictions.ts \
 *     --out benchmark/results/predictions.json
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

/** One corpus' raw lines and the per-line oracle/predicted templates. */
export interface CorpusPrediction {
  readonly dataset: string;
  readonly lines: readonly string[];
  readonly oracle: readonly string[];
  readonly parsed: readonly string[];
}

/** The export consumed by the independent evaluator script. */
export interface PredictionExport {
  readonly provenance: {
    readonly system: string;
    readonly label: string;
    readonly corpora: number;
    readonly lines: number;
  };
  readonly corpora: readonly CorpusPrediction[];
}

interface CorpusRow {
  readonly dataset: string;
  readonly lines: readonly string[];
  readonly oracle: readonly string[];
  readonly parsed: readonly string[];
}

/**
 * Assemble and validate the export payload.
 *
 * A length mismatch or duplicate dataset is a harness bug, not a scoring
 * difference: it would make the independent evaluator silently compare the
 * wrong lines, so it throws before anything is written.
 */
export function buildPredictionExport(
  system: { readonly id: string; readonly label: string },
  rows: readonly CorpusRow[],
): PredictionExport {
  const seen = new Set<string>();
  let lines = 0;
  for (const row of rows) {
    if (seen.has(row.dataset)) {
      throw new Error(`duplicate dataset ${row.dataset} in prediction export`);
    }
    seen.add(row.dataset);
    if (row.lines.length !== row.oracle.length || row.lines.length !== row.parsed.length) {
      throw new Error(
        `${row.dataset}: lines=${row.lines.length}, oracle=${row.oracle.length}, ` +
          `parsed=${row.parsed.length} must agree`,
      );
    }
    lines += row.lines.length;
  }
  return {
    provenance: {
      system: system.id,
      label: system.label,
      corpora: rows.length,
      lines,
    },
    corpora: rows.map((row) => ({
      dataset: row.dataset,
      lines: [...row.lines],
      oracle: [...row.oracle],
      parsed: [...row.parsed],
    })),
  };
}

interface CliArgs {
  readonly out: string;
  readonly datasets: string;
  readonly cacheDir: string;
  readonly system: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const eq = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  return {
    out: get('--out') ?? 'benchmark/results/predictions.json',
    datasets: get('--datasets') ?? 'all',
    cacheDir: get('--cache-dir') ?? '.cache/loghub',
    system: get('--system') ?? 'engine',
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const systems = buildSystems([args.system]);
  const system = systems[0];
  if (!system) throw new Error(`unknown benchmark system "${args.system}"`);

  const corpora = await loadCorpora(selectSpecs(args.datasets), { cacheDir: args.cacheDir });
  const rows: CorpusRow[] = [];
  for (const corpus of corpora) {
    const run = await system.run(corpus);
    rows.push({
      dataset: corpus.name,
      lines: corpus.lines,
      oracle: corpus.oracle,
      parsed: run.templates,
    });
  }

  const payload = buildPredictionExport(system, rows);
  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  process.stdout.write(
    `exported ${payload.provenance.corpora} corpora, ${payload.provenance.lines} lines ` +
      `(${payload.provenance.label}) -> ${args.out}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`export predictions failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
