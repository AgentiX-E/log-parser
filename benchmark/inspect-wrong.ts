/**
 * Diagnostic: what did the pipeline produce, and what did the model say?
 *
 * The benchmark report keeps scores, not strings, so a regression that moves one
 * corpus by 12pp arrives as two numbers with no way to read the template that
 * caused it. This script runs one corpus through the chosen systems and writes
 * every mismatching line (raw line, oracle template, produced template) together
 * with the raw answers the provider returned, so a wrong number can be traced to
 * either the model or the control plane instead of guessed at.
 *
 * Usage:
 *   npx tsx benchmark/inspect-wrong.ts --datasets HPC --systems engine+llm \
 *     --out benchmark/results/inspect.json
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  computeTemplateMetrics,
  type BatchExtractionOptions,
  type BenchmarkCorpus,
  type IBatchLLMProvider,
  type ILLMProvider,
  type LlmBatchExtractionResult,
  type LlmTemplateResult,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';
import { resolveProvider } from './provider.js';

interface RecordedAnswer {
  readonly system: string;
  readonly samples: readonly string[];
  readonly template: string;
}

/** A provider wrapper that records every answer without changing one byte. */
function recording(provider: ILLMProvider, log: RecordedAnswer[]): IBatchLLMProvider {
  const base = provider as Partial<IBatchLLMProvider>;
  return {
    modelId: provider.modelId,
    supportsBatching: true as const,
    extractTemplate(samples): Promise<LlmTemplateResult> {
      return provider.extractTemplate(samples).then((result) => {
        log.push({ system: provider.modelId, samples, template: result.template });
        return result;
      });
    },
    extractTemplateBatches(
      groups,
      options?: BatchExtractionOptions,
    ): Promise<LlmBatchExtractionResult> {
      if (typeof base.extractTemplateBatches === 'function') {
        return base.extractTemplateBatches(groups, options).then((result) => {
          groups.forEach((samples, index) => {
            log.push({
              system: provider.modelId,
              samples,
              template: result.templates[index]?.template ?? '',
            });
          });
          return result;
        });
      }
      return Promise.all(groups.map((samples) => provider.extractTemplate(samples))).then(
        (templates) => {
          groups.forEach((samples, index) => {
            log.push({ system: provider.modelId, samples, template: templates[index]!.template });
          });
          return { templates };
        },
      );
    },
  };
}

function parseArgs(argv: readonly string[]): {
  datasets: string;
  systems: readonly string[];
  out: string;
  runs: number;
} {
  const get = (flag: string): string | undefined => {
    const eq = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  return {
    datasets: get('--datasets') ?? 'HPC',
    systems: (get('--systems') ?? 'engine+llm').split(',').map((id) => id.trim()),
    out: get('--out') ?? 'benchmark/results/inspect.json',
    runs: Math.max(1, Number(get('--runs') ?? '1')),
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const resolved = resolveProvider();
  if (!resolved) {
    console.error('inspect-wrong needs DEEPSEEK_API_KEY or ZHIPU_API_KEY');
    process.exit(2);
  }
  const answers: RecordedAnswer[] = [];
  const provider = recording(resolved.provider, answers);
  const systems = buildSystems(args.systems, { provider });
  const corpora: BenchmarkCorpus[] = await loadCorpora(selectSpecs(args.datasets), {
    cacheDir: '.cache/loghub',
    refresh: false,
  });

  const report: Record<string, unknown>[] = [];
  for (const system of systems) {
    for (const corpus of corpora) {
      for (let repetition = 0; repetition < args.runs; repetition++) {
        const run = await system.run(corpus);
        const mismatches: { index: number; line: string; oracle: string; produced: string }[] = [];
        for (let index = 0; index < corpus.lines.length; index++) {
          const produced = run.templates[index]!;
          const oracle = corpus.oracle[index]!;
          if (produced !== oracle) {
            mismatches.push({ index, line: corpus.lines[index]!, oracle, produced });
          }
        }
        report.push({
          system: system.id,
          dataset: corpus.name,
          run: repetition,
          lines: corpus.lines.length,
          metrics: computeTemplateMetrics(corpus.oracle, run.templates),
          mismatches: mismatches.length,
          wrong: mismatches,
        });
      }
    }
  }

  const payload = {
    provenance: {
      commit: process.env.GITHUB_SHA ?? 'local',
      generatedAt: new Date().toISOString(),
      provider: resolved.label,
    },
    report,
    answers,
  };
  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`wrote ${args.out}: ${answers.length} recorded answers, ${report.length} runs`);
}

await main();
