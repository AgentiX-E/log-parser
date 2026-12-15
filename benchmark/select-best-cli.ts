/**
 * CLI over the selection seam. Reads a benchmark artefact, ranks the deliverable
 * combinations by normalised accuracy+cost utility, and asserts that the shipped
 * default is the winner. Exits non-zero on a mismatch so CI fails loudly.
 *
 *   npx tsx benchmark/select-best-cli.ts \
 *     --json benchmark/results/deterministic.json --shipped engine \
 *     --out benchmark/results/selection.md
 */
import { readFileSync, writeFileSync } from 'node:fs';

import type { SystemResult } from '@agentix-e/log-parser-core';

import { assertShippedIsBest, DEFAULT_SELECTION, type SelectionWeights } from './select-best.js';

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const jsonPath = flag('json') ?? 'benchmark/results/deterministic.json';
const shipped = flag('shipped') ?? 'engine';

// Weights are overridable for sensitivity tables, but every override is printed so
// no ranking can be quoted without saying which price of accuracy produced it.
const weights: SelectionWeights = {
  accuracyWeight: Number(flag('accuracy-weight') ?? DEFAULT_SELECTION.accuracyWeight),
  costWeight: Number(flag('cost-weight') ?? DEFAULT_SELECTION.costWeight),
  costScale: Number(flag('cost-scale') ?? DEFAULT_SELECTION.costScale),
};

const artefact = JSON.parse(readFileSync(jsonPath, 'utf8')) as { systems: SystemResult[] };
const guard = assertShippedIsBest(shipped, artefact.systems, weights);

const lines: string[] = [
  '# Combination selection',
  '',
  `Artefact: \`${jsonPath}\`. Shipped default: \`${shipped}\`.`,
  '',
  `Utility = ${weights.accuracyWeight} × FTA + ${weights.costWeight} × efficiency, ` +
    `where efficiency = 1 / (1 + tokensPer1k / ${weights.costScale}).`,
  'Oracle ceiling and failed rows are excluded: they are not deliverable.',
  '',
  '| Rank | System | Utility | FTA | Tokens/1k |',
  '|---:|---|---:|---:|---:|',
];
guard.ranking.forEach((row, index) => {
  lines.push(
    `| ${index + 1} | ${row.id}${row.id === shipped ? ' **(shipped)**' : ''} | ` +
      `${row.utility.toFixed(4)} | ${row.fta.toFixed(4)} | ${row.tokensPerThousandLines.toFixed(0)} |`,
  );
});
lines.push('', `Seam: **pass** — shipped \`${shipped}\` is the scored winner.`, '');

const report = lines.join('\n');
const outPath = flag('out');
if (outPath !== undefined) {
  writeFileSync(outPath, report, 'utf8');
  process.stdout.write(`${report}\nWrote ${outPath}\n`);
} else {
  process.stdout.write(`${report}\n`);
}
