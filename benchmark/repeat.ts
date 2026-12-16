/**
 * Repeat protocol — run the same suite N times on one commit.
 *
 * A single run measures a system to about ±1.5pp of macro FTA and ±7pp per
 * corpus, because the provider's output is not identical for identical input even
 * at `temperature: 0` (docs 56). This CLI gathers N runs of the same suite, writes
 * each run's artefact, and publishes the median with its observed range from
 * `repeat-protocol.ts` — the measurement that lets a delta be called real or
 * noise.
 *
 * Usage:
 *   npx tsx benchmark/repeat.ts --runs 3 --systems engine,engine+llm --datasets all
 *
 * Flags:
 *   --runs n             number of repetitions (default 3; must be >= 1)
 *   --datasets all|A,B   dataset selector (default: all)
 *   --systems ids        comma-separated system ids (default: engine,engine+llm)
 *   --out path           JSON artefact path (default: benchmark/results/repeat.json)
 *   --md path            Markdown report path (default: benchmark/results/repeat.md)
 *   --cache-dir path     corpus cache directory (default: .cache/loghub)
 *   --refresh            ignore the corpus cache
 *   --strict             exit non-zero when any system failed a dataset
 *   --quiet              only print the final summary
 */

import { execSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { formatPercent, runSuite, type SystemResult } from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { resolveProvider, resolveReflectionProvider } from './provider.js';
import { renderRepeatMarkdown, summariseRepeats, type RepeatRunInput } from './repeat-protocol.js';
import { buildSystems } from './systems.js';

interface CliArgs {
  readonly runs: number;
  readonly datasets: string;
  readonly systems: readonly string[];
  readonly out: string;
  readonly md: string;
  readonly cacheDir: string;
  readonly refresh: boolean;
  readonly strict: boolean;
  readonly quiet: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const systems = get('--systems');
  const runsText = get('--runs') ?? '3';
  const runs = Number(runsText);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`--runs must be a positive integer, got "${runsText}"`);
  }
  return {
    runs,
    datasets: get('--datasets') ?? 'all',
    systems: (systems ?? 'engine,engine+llm').split(',').map((id) => id.trim()),
    out: get('--out') ?? 'benchmark/results/repeat.json',
    md: get('--md') ?? 'benchmark/results/repeat.md',
    cacheDir: get('--cache-dir') ?? '.cache/loghub',
    refresh: argv.includes('--refresh'),
    strict: argv.includes('--strict'),
    quiet: argv.includes('--quiet'),
  };
}

function gitSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const specs = selectSpecs(args.datasets);
  const resolved = resolveProvider();
  const reflection = resolveReflectionProvider();
  const systems = buildSystems(args.systems, {
    provider: resolved?.provider,
    reflectionProvider: reflection?.provider,
  });

  console.log(
    `repeat protocol: ${specs.length} corpora, ${systems.length} systems, ${args.runs} runs`,
  );
  console.log(`  provider: ${resolved?.label ?? 'none (deterministic only)'}`);
  if (reflection) console.log(`  reflection provider: ${reflection.label}`);

  const corpora = await loadCorpora(
    specs,
    { cacheDir: args.cacheDir, refresh: args.refresh },
    (corpus) => {
      if (!args.quiet) {
        console.log(
          `  loaded ${corpus.name.padEnd(12)} ${String(corpus.lines.length).padStart(5)} lines`,
        );
      }
    },
  );

  const runs: (readonly SystemResult[])[] = [];
  const startedAt = Date.now();
  for (let run = 1; run <= args.runs; run++) {
    console.log(`  run ${run}/${args.runs}`);
    const suite = await runSuite(systems, corpora, {
      onProgress: (progress) => {
        if (args.quiet) return;
        if (progress.failure) {
          console.log(`    ✗ ${progress.system}/${progress.dataset}: ${progress.failure.reason}`);
          return;
        }
        const metrics = progress.result!.metrics;
        console.log(
          `    ${progress.system.padEnd(18)} ${progress.dataset.padEnd(12)} ` +
            `FTA ${formatPercent(metrics.fta).padStart(6)}  GA ${formatPercent(metrics.ga).padStart(6)}  ` +
            `PA ${formatPercent(metrics.pa).padStart(6)}`,
        );
      },
    });
    runs.push(suite.results);
  }

  const summary = summariseRepeats(
    runs.map((systemsOfRun): RepeatRunInput => ({ systems: systemsOfRun })),
  );
  const elapsedMs = Date.now() - startedAt;
  const markdown = renderRepeatMarkdown(summary);

  const artefact = {
    provenance: {
      commit: gitSha(),
      generatedAt: new Date().toISOString(),
      node: process.version,
      provider: resolved?.label ?? null,
      reflectionProvider: reflection?.label ?? null,
      runs: args.runs,
      elapsedMs,
      protocol:
        'median and observed range over repetitions of one commit; ' +
        'Content -> EventTemplate, TA-Eval-Rep metrics',
    },
    summary,
  };

  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, `${JSON.stringify(artefact, null, 2)}\n`, 'utf8');
  await mkdir(dirname(args.md), { recursive: true });
  await writeFile(args.md, markdown, 'utf8');

  console.log('');
  console.log(markdown);
  console.log(`wrote ${args.out} and ${args.md}`);

  const failed = runs[runs.length - 1]!.filter((result) => result.failures.length > 0);
  if (failed.length > 0) {
    for (const result of failed) {
      for (const failure of result.failures) {
        console.error(`incomplete: ${result.system}/${failure.dataset}: ${failure.reason}`);
      }
    }
    if (args.strict) {
      console.error('strict mode: at least one system did not complete every dataset');
      process.exit(1);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
