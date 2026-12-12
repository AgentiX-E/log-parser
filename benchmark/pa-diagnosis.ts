/**
 * Parsing-accuracy error diagnosis.
 *
 * GA says "the groups are right"; PA says "the template string is right". This
 * project's gap to SOTA is concentrated in PA, so the useful question is not "how
 * much" but "which mistake". This tool parses each corpus, scores it through
 * `computeTemplateMetrics` exactly like the harness, then explains the lines that
 * lost PA — no tokens, no separate metric.
 *
 * The explanation lives in `@agentix-e/log-parser-core`, so the taxonomy the
 * report states is unit-tested rather than inline in a script.
 *
 * Usage:
 *   npx tsx benchmark/pa-diagnosis.ts --datasets all --top 6 \
 *     --md benchmark/results/pa-diagnosis.md --json benchmark/results/pa-diagnosis.json
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  diagnoseCorpus,
  renderDiagnosisMarkdown,
  sumKinds,
  type CorpusDiagnosis,
  type DiagnosisReport,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };

  const selector = get('--datasets') ?? 'all';
  const systemId = get('--systems') ?? 'engine';
  const topN = Number(get('--top') ?? '5');
  const mdPath = get('--md') ?? 'benchmark/results/pa-diagnosis.md';
  const jsonPath = get('--json') ?? mdPath.replace(/\.md$/, '.json');
  const cacheDir = get('--cache-dir') ?? '.cache/loghub';

  const [system] = buildSystems([systemId]);
  if (system === undefined) throw new Error(`unknown system: ${systemId}`);

  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });

  const diagnosed: CorpusDiagnosis[] = [];
  for (const corpus of corpora) {
    const run = await system.run(corpus);
    if (run.templates.length !== corpus.lines.length) {
      throw new Error(
        `${corpus.name}: ${run.templates.length} templates for ${corpus.lines.length} lines`,
      );
    }
    const diagnosis = diagnoseCorpus(corpus.name, corpus.oracle, run.templates, topN);
    diagnosed.push(diagnosis);
    process.stderr.write(
      `${corpus.name}: PA ${(diagnosis.pa * 100).toFixed(1)}%, ${diagnosis.wrongLines} wrong lines\n`,
    );
  }

  const report: DiagnosisReport = {
    system: system.label,
    corpora: diagnosed,
    kinds: sumKinds(diagnosed),
  };

  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, renderDiagnosisMarkdown(report), 'utf8');

  process.stderr.write(`wrote ${jsonPath} and ${mdPath}\n`);
}

await main();
