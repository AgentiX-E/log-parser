/**
 * CLI wrapper for the evaluation-protocol parity report.
 *
 * Reads the per-line prediction export, verifies that the canonical metrics it
 * recomputes equal the deterministic artefact, then scores the same predictions
 * under VarParser's published canonicalisation and writes JSON + Markdown.
 *
 * Usage:
 *   npx tsx benchmark/varparser-protocol-cli.ts \
 *     --predictions benchmark/results/predictions.json \
 *     --json benchmark/results/deterministic.json \
 *     --out benchmark/results/varparser-protocol.json \
 *     --md benchmark/results/varparser-protocol.md
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { computeTemplateMetrics } from '@agentix-e/log-parser-core';

import type { CorpusPrediction, PredictionExport } from './export-predictions.js';
import {
  buildVarParserProtocolReport,
  renderVarParserProtocolMarkdown,
} from './varparser-protocol.js';
import { verifyVarParserTranscription } from './varparser-ledger.js';

interface CliArgs {
  readonly predictions: string;
  readonly json: string;
  readonly out: string;
  readonly md: string;
  readonly label?: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    predictions: get('--predictions') ?? 'benchmark/results/predictions.json',
    json: get('--json') ?? 'benchmark/results/deterministic.json',
    out: get('--out') ?? 'benchmark/results/varparser-protocol.json',
    md: get('--md') ?? 'benchmark/results/varparser-protocol.md',
    label: get('--label'),
  };
}

interface DeterministicSystem {
  readonly label: string;
  readonly datasets: readonly {
    readonly dataset: string;
    readonly metrics: { readonly ga: number; readonly pa: number; readonly fta: number };
  }[];
}
interface DeterministicArtefact {
  readonly systems: readonly DeterministicSystem[];
}

/** Fail when the prediction export and deterministic artefact disagree. */
function verifyCanonicalAgreement(
  corpora: readonly CorpusPrediction[],
  artefact: DeterministicArtefact,
  label: string | undefined,
): void {
  const system = label
    ? artefact.systems.find((candidate) => candidate.label === label)
    : artefact.systems.find((candidate) => candidate.label.includes('Drain only'));
  if (!system) {
    throw new Error(`deterministic system "${label ?? 'engine'}" not found`);
  }
  const expected = new Map(system.datasets.map((row) => [row.dataset, row.metrics]));
  for (const corpus of corpora) {
    const target = expected.get(corpus.dataset);
    if (!target) throw new Error(`deterministic artefact is missing corpus ${corpus.dataset}`);
    const measured = computeTemplateMetrics(corpus.oracle, corpus.parsed);
    for (const key of ['ga', 'pa', 'fta'] as const) {
      if (Math.abs(measured[key] - target[key]) > 1e-9) {
        throw new Error(
          `${corpus.dataset} ${key}: predictions=${measured[key].toFixed(6)} ` +
            `deterministic=${target[key].toFixed(6)} — refusing to report a stale export`,
        );
      }
    }
  }
}

async function write(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, 'utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const payload = JSON.parse(await readFile(args.predictions, 'utf8')) as PredictionExport;
  const artefact = JSON.parse(await readFile(args.json, 'utf8')) as DeterministicArtefact;
  verifyCanonicalAgreement(payload.corpora, artefact, args.label);

  verifyVarParserTranscription();
  const report = buildVarParserProtocolReport(payload.corpora);
  await write(args.out, `${JSON.stringify(report, null, 2)}\n`);
  await write(args.md, renderVarParserProtocolMarkdown(report));
  const { protocol14, canonical14 } = report;
  console.log(
    `protocol parity: 14-corpus canonical GA ${(canonical14.ga * 100).toFixed(2)}% / ` +
      `PA ${(canonical14.pa * 100).toFixed(2)}% / FTA ${(canonical14.fta * 100).toFixed(2)}%; ` +
      `VarParser protocol GA ${(protocol14.ga * 100).toFixed(2)}% / ` +
      `PA ${(protocol14.pa * 100).toFixed(2)}% / FTA ${(protocol14.fta * 100).toFixed(2)}%`,
  );
}

await main();
