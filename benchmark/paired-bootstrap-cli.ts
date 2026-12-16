/**
 * Statistical evidence for the head-to-head margins: paired corpus-level
 * bootstrap intervals and exact sign-flip p-values for the 14-corpus VarParser
 * comparison and the 16-corpus SCOPE comparison.
 *
 * Zero tokens: this reads the deterministic artefact written by the benchmark
 * stage. It exists because a macro delta without an interval is a point estimate
 * whose sign may not survive resampling the corpora, and a journal submission
 * should publish the interval beside the point.
 *
 * Usage:
 *   npx tsx benchmark/paired-bootstrap-cli.ts \
 *     --json benchmark/results/deterministic.json \
 *     --out  benchmark/results/paired-bootstrap.json \
 *     --md   benchmark/results/paired-bootstrap.md
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { SCOPE_PER_CORPUS_2K, headToHead, type EngineDataset } from './head-to-head.js';
import {
  DEFAULT_ALPHA,
  DEFAULT_ITERATIONS,
  DEFAULT_SEED,
  pairedComparison,
  renderPairedBootstrapMarkdown,
  type PairedBootstrapReport,
} from './paired-bootstrap.js';
import { compareToVarParser, selectVarParserCorpora } from './varparser-ledger.js';

interface CliArgs {
  readonly json: string;
  readonly out: string;
  readonly md: string;
  readonly label: string;
  readonly iterations: number;
  readonly seed: number;
  readonly alpha: number;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const eq = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const numeric = (flag: string, fallback: number): number => {
    const raw = get(flag);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new Error(`${flag} must be a number, got "${raw}"`);
    }
    return value;
  };
  return {
    json: get('--json') ?? 'benchmark/results/deterministic.json',
    out: get('--out') ?? 'benchmark/results/paired-bootstrap.json',
    md: get('--md') ?? 'benchmark/results/paired-bootstrap.md',
    label: get('--label') ?? 'log-parser (Drain only)',
    iterations: numeric('--iterations', DEFAULT_ITERATIONS),
    seed: numeric('--seed', DEFAULT_SEED),
    alpha: numeric('--alpha', DEFAULT_ALPHA),
  };
}

interface ArtefactDataset {
  readonly dataset: string;
  readonly metrics: { readonly ga: number; readonly pa: number; readonly fta: number };
}
interface ArtefactSystem {
  readonly label: string;
  readonly datasets: readonly ArtefactDataset[];
}
interface Artefact {
  readonly systems: readonly ArtefactSystem[];
}

async function write(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, 'utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const artefact = JSON.parse(await readFile(args.json, 'utf8')) as Artefact;
  const system = artefact.systems.find((candidate) => candidate.label === args.label);
  if (!system) {
    throw new Error(`system label "${args.label}" not found in ${args.json}`);
  }

  const engineRows: readonly EngineDataset[] = system.datasets.map((row) => ({
    dataset: row.dataset,
    ga: row.metrics.ga,
    pa: row.metrics.pa,
    fta: row.metrics.fta,
  }));

  const options = { iterations: args.iterations, seed: args.seed, alpha: args.alpha };
  const varparserEngineRows = selectVarParserCorpora(engineRows);
  const varparserRows = compareToVarParser(varparserEngineRows).rows;
  const scopeRows = headToHead(engineRows, SCOPE_PER_CORPUS_2K).rows;

  const report: PairedBootstrapReport = {
    varparser: pairedComparison(varparserRows, options),
    scope: pairedComparison(scopeRows, options),
  };

  const payload = {
    provenance: {
      engineArtefact: args.json,
      engineLabel: args.label,
      method:
        'paired corpus-level percentile bootstrap and exact two-sided sign-flip test ' +
        '(engine minus competitor)',
      iterations: args.iterations,
      seed: args.seed,
      alpha: args.alpha,
      varparserCorpora: varparserRows.length,
      scopeCorpora: scopeRows.length,
    },
    ...report,
  };

  await Promise.all([
    write(args.out, `${JSON.stringify(payload, null, 2)}\n`),
    write(args.md, `${renderPairedBootstrapMarkdown(report)}\n`),
  ]);

  const summary = (name: string, comparison: PairedBootstrapReport['varparser']): string =>
    `${name}: FTA ${signedPp(comparison.fta.observed)} ` +
    `[${signedPp(comparison.fta.ciLow)}, ${signedPp(comparison.fta.ciHigh)}] ` +
    `p=${comparison.fta.pValue.toFixed(4)}; ` +
    `PA ${signedPp(comparison.pa.observed)} ` +
    `[${signedPp(comparison.pa.ciLow)}, ${signedPp(comparison.pa.ciHigh)}] ` +
    `p=${comparison.pa.pValue.toFixed(4)}`;
  process.stdout.write(
    `paired bootstrap (${args.iterations} resamples, seed ${args.seed}) -> ${args.out}\n` +
      `  ${summary('VarParser (14)', report.varparser)}\n` +
      `  ${summary('SCOPE (16)', report.scope)}\n`,
  );
}

function signedPp(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;
}

main().catch((error: unknown) => {
  process.stderr.write(`paired bootstrap failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
