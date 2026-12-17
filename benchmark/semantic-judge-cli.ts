/**
 * CLI for the semantic position adjudication probe.
 *
 * Usage:
 *   npx tsx benchmark/semantic-judge-cli.ts --datasets all --runs 3 \
 *     --out benchmark/results/semantic-judge.json \
 *     --md benchmark/results/semantic-judge.md
 *
 * Requires DEEPSEEK_API_KEY or ZHIPU_API_KEY; exits 2 without one.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { isCorpusConventionAuditor, isPositionAdjudicator } from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { resolveProvider } from './provider.js';
import {
  SHARED_14,
  SEMANTIC_FTA_TARGET,
  judgeFamilies,
  renderSemanticReport,
  scoreCorpora,
  selectAuditedFamilies,
  selectBlindFamilies,
  selectRareFamilies,
  selectWrongFamilies,
  summarizeRun,
  type SemanticCorpus,
  type SelectorMode,
} from './semantic-judge.js';
import { buildSystems } from './systems.js';

function flag(argv: readonly string[], name: string, fallback: string): string {
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const datasets = flag(argv, '--datasets', 'all');
  const runs = Math.max(1, Number(flag(argv, '--runs', '1')));
  const batchSize = Math.max(1, Number(flag(argv, '--batch', '25')));
  const selectorArg = flag(argv, '--selector', 'probe');
  if (
    selectorArg !== 'probe' &&
    selectorArg !== 'blind' &&
    selectorArg !== 'rare' &&
    selectorArg !== 'convention'
  ) {
    throw new Error(`--selector must be probe, blind, rare or convention, got "${selectorArg}"`);
  }
  const selector: SelectorMode = selectorArg;
  const out = flag(argv, '--out', 'benchmark/results/semantic-judge.json');
  const md = flag(argv, '--md', 'benchmark/results/semantic-judge.md');
  const cacheDir = flag(argv, '--cache-dir', '.cache/loghub');

  const resolved = resolveProvider();
  if (resolved === null || !isPositionAdjudicator(resolved.provider)) {
    console.error('semantic-judge needs DEEPSEEK_API_KEY or ZHIPU_API_KEY');
    process.exit(2);
  }
  const adjudicator = resolved.provider;
  const auditor = isCorpusConventionAuditor(resolved.provider) ? resolved.provider : null;
  if (selector === 'convention' && auditor === null) {
    console.error('semantic-judge --selector convention needs a provider with auditConventions');
    process.exit(2);
  }

  const [system] = buildSystems(['engine']);
  if (system === undefined) throw new Error('engine system is unavailable');
  const corpora = await loadCorpora(selectSpecs(datasets), {
    cacheDir,
    refresh: false,
  });

  const inputs: SemanticCorpus[] = [];
  for (const corpus of corpora) {
    const run = await system.run(corpus);
    inputs.push({
      dataset: corpus.name,
      lines: corpus.lines,
      oracle: corpus.oracle,
      parsed: run.templates,
    });
  }
  const select =
    selector === 'probe'
      ? selectWrongFamilies
      : selector === 'rare'
        ? selectRareFamilies
        : selectBlindFamilies;
  let selections = inputs.map((corpus) => select(corpus));
  let auditPromptTokens = 0;
  let auditCompletionTokens = 0;
  let auditCalls = 0;
  if (selector === 'convention' && auditor !== null) {
    const audited = [];
    for (const selection of selections) {
      const audit = await auditor.auditConventions(
        selection.families.map((family) => family.template),
      );
      auditCalls += 1;
      auditPromptTokens += audit.usage?.promptTokens ?? 0;
      auditCompletionTokens += audit.usage?.completionTokens ?? 0;
      audited.push(selectAuditedFamilies(selection, audit.suspectIndices));
    }
    selections = audited;
  }
  const families = selections.flatMap((selection) => selection.families);
  console.error(
    `${inputs.length} corpora, selector=${selector}, ${families.length} answerable families ` +
      `(${selections.reduce((sum, s) => sum + s.ineligibleFamilies, 0)} skipped)`,
  );

  const reports = [];
  for (let run = 1; run <= runs; run++) {
    const judged = await judgeFamilies(adjudicator, families, { batchSize });
    const scores = scoreCorpora(inputs, selections, judged.decisions);
    reports.push(
      summarizeRun(resolved.label, run, scores, {
        promptTokens: judged.promptTokens + auditPromptTokens,
        completionTokens: judged.completionTokens + auditCompletionTokens,
        calls: judged.calls + auditCalls,
      }),
    );
  }

  const payload = {
    model: resolved.label,
    selector,
    target: SEMANTIC_FTA_TARGET,
    sharedCorpora: SHARED_14,
    runs: reports,
  };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await mkdir(dirname(md), { recursive: true });
  await writeFile(md, renderSemanticReport(resolved.label, reports, selector), 'utf8');
  console.error(`wrote ${out} and ${md}`);
}

await main();
