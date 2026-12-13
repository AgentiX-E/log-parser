/**
 * How much room the annotation leaves.
 *
 * The deterministic harness answers "how accurate is the parser". This answers the
 * question underneath it: how accurate could *any* parser that keeps the line's own
 * whitespace tokens be, on this same oracle? The number is computed from the oracle
 * and the input alone — no parser is involved — so it cannot be tuned, and the gap
 * between it and the score is the only headroom that a mechanism can win.
 *
 * Zero tokens, zero network. Runs beside the score in CI so a claim of "we are
 * behind" is always read together with the ceiling it is behind.
 *
 * Usage:
 *   npx tsx benchmark/token-ceiling.ts --datasets all \
 *     --md benchmark/results/token-ceiling.md \
 *     --json benchmark/results/token-ceiling.json
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  buildCeilingReport,
  computeTemplateMetrics,
  computeTokenCeiling,
  renderCeilingMarkdown,
  type CeilingReportEntry,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

function flag(argv: readonly string[], name: string, fallback: string): string {
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const selector = flag(argv, '--datasets', 'all');
  const systemId = flag(argv, '--systems', 'engine');
  const mdPath = flag(argv, '--md', 'benchmark/results/token-ceiling.md');
  const jsonPath = flag(argv, '--json', mdPath.replace(/\.md$/, '.json'));
  const cacheDir = flag(argv, '--cache-dir', '.cache/loghub');

  const [system] = buildSystems([systemId]);
  if (system === undefined) throw new Error(`unknown system: ${systemId}`);

  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });
  const entries: CeilingReportEntry[] = [];

  for (const corpus of corpora) {
    const parsed = await system.run(corpus);
    const metrics = computeTemplateMetrics(corpus.oracle, parsed.templates);
    const token = computeTokenCeiling(corpus.oracle, corpus.lines);
    const runCeiling = computeTokenCeiling(corpus.oracle, corpus.lines, 'run');
    entries.push({
      dataset: corpus.name,
      token,
      run: runCeiling,
      pa: metrics.pa,
      fta: metrics.fta,
    });
    process.stderr.write(
      `${corpus.name}: PA ${(metrics.pa * 100).toFixed(1)}% / token ceiling ${(token.lineCeiling * 100).toFixed(1)}% / run ceiling ${(runCeiling.lineCeiling * 100).toFixed(1)}% (${token.shapeBoundLines} shape, ${token.literalBoundLines} literal)\n`,
    );
  }

  const report = buildCeilingReport(system.label, entries);
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, renderCeilingMarkdown(report), 'utf8');
  process.stderr.write(`wrote ${jsonPath} and ${mdPath}\n`);
}

await main();
