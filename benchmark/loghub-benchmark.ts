/**
 * Loghub-2.0 SOTA benchmark — authoritative entry point.
 *
 * Every number this script prints is produced by `computeTemplateMetrics` (the
 * TA-Eval-Rep conformant implementation) over the published oracle, so the output
 * is directly comparable with the leaderboards in the literature.
 *
 * Protocol (must not drift, or numbers stop being comparable):
 *   input  = `Content` column of the structured CSV
 *   oracle = `EventTemplate` column of the same row
 *   score  = GA / FGA / PA / PTA / RTA / FTA, macro-averaged over 16 datasets
 *
 * Usage:
 *   npx tsx benchmark/loghub-benchmark.ts --systems drain-ts-default,engine
 *   npx tsx benchmark/loghub-benchmark.ts --systems drain-ts-default,engine,engine+llm,engine+llm
 *   npx tsx benchmark/loghub-benchmark.ts --datasets HDFS,Proxifier --systems engine
 *
 * Flags:
 *   --datasets all|A,B       dataset selector (default: all 16)
 *   --systems ids            comma-separated system ids (default: deterministic set)
 *   --out path               JSON artefact path
 *   --md path                Markdown report path
 *   --cache-dir path         corpus cache directory (default: .cache/loghub)
 *   --refresh                ignore the corpus cache
 *   --min-fta value          exit non-zero when the best system scores below it
 *   --strict                 exit non-zero when any system failed a dataset
 *   --quiet                  only print the final tables
 */

import { execSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import {
  ablationVariantFrom,
  computeAblationDeltas,
  formatPercent,
  renderAblationMarkdown,
  renderAccuracyCostChart,
  renderDatasetMatrixMarkdown,
  renderLeaderboardMarkdown,
  runSuite,
  sortByImpact,
} from '@agentix-e/log-parser-core';
import type {
  AblationVariant,
  BenchmarkSystem,
  CostPoint,
  ILLMProvider,
  SotaReference,
  SystemResult,
} from '@agentix-e/log-parser-core';
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';
import { CHART_METRICS, CONFIGURED_CHART_TITLE, chartPathFor } from './charts.js';
import { REFERENCE_POINTS, undisclosedFootnote } from './competitors.js';
import { loadCorpora, selectSpecs } from './corpora.js';
import { ABLATIONS, buildSystems } from './systems.js';

/** Parsed command line. */
interface CliArgs {
  readonly datasets: string;
  readonly systems: readonly string[];
  readonly out: string;
  readonly md: string;
  readonly svg: string;
  readonly cacheDir: string;
  readonly refresh: boolean;
  readonly minFta: number | null;
  /**
   * Fail the run when any system could not complete a dataset.
   *
   * A macro average is taken over completed datasets only, so a system that
   * crashed on the hard corpora is ranked on the easy ones. On by default in CI;
   * a locally-exploratory run can leave it off.
   */
  readonly strict: boolean;
  readonly quiet: boolean;
}

const DEFAULT_SYSTEMS = ['drain-ts-default', 'engine', 'engine+llm'];

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };

  const systems = get('--systems');
  const minFta = get('--min-fta');
  const md = get('--md') ?? 'benchmark/results/leaderboard.md';

  return {
    datasets: get('--datasets') ?? 'all',
    systems: systems === undefined ? DEFAULT_SYSTEMS : systems.split(',').map((id) => id.trim()),
    out: get('--out') ?? 'benchmark/results/loghub.json',
    md,
    svg: get('--svg') ?? md.replace(/\.md$/, '') + '.svg',
    cacheDir: get('--cache-dir') ?? '.cache/loghub',
    refresh: argv.includes('--refresh'),
    minFta: minFta === undefined ? null : Number(minFta),
    strict: argv.includes('--strict'),
    quiet: argv.includes('--quiet'),
  };
}

/**
 * Resolve an LLM provider from the environment.
 *
 * DeepSeek is the default because it is the cheapest model that satisfies the
 * extraction contract; Zhipu is accepted as the second provider so that a run is
 * never blocked by a single vendor's quota (the failure mode we actually hit).
 */
export function resolveProvider(
  env: NodeJS.ProcessEnv = process.env,
): { provider: ILLMProvider; label: string } | null {
  // An unset repository variable arrives as an empty string, not as undefined.
  // Treating it as a value made the workflow fail with "model is required".
  const model = env.LOG_PARSER_BENCH_LLM_MODEL?.trim() || undefined;

  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  if (deepseekKey) {
    return {
      provider: new OpenAICompatibleProvider({
        provider: 'deepseek',
        model: model ?? 'deepseek-chat',
        apiKey: deepseekKey,
      }),
      label: `deepseek/${model ?? 'deepseek-chat'}`,
    };
  }

  const zhipuKey = env.ZHIPU_API_KEY?.trim();
  if (zhipuKey) {
    return {
      provider: new OpenAICompatibleProvider({
        provider: 'custom',
        model: model ?? 'glm-4-flash',
        apiKey: zhipuKey,
        baseURL: 'https://open.bigmodel.cn/api/paas/v4',
      }),
      label: `zhipu/${model ?? 'glm-4-flash'}`,
    };
  }

  return null;
}

/** Reference points from the literature, quoted with their source. */
const SOTA_REFERENCES: Readonly<Record<string, SotaReference>> = {
  lilac: {
    system: 'LILAC',
    // Same 2k corpora this harness scores (its baseline columns reproduce the
    // published Loghub-2k numbers row for row), so the gap is like for like. It
    // reports 14 datasets; ours adds Android and Windows, which Loghub-2.0 does
    // not annotate.
    ga: 0.927,
    pa: 0.842,
    fta: 0.81,
    source:
      'Jiang et al., "LILAC: Log Parsing using LLMs with Adaptive Parsing Cache", FSE 2024, Table 3',
  },
};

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
  let systems: BenchmarkSystem[];
  try {
    systems = buildSystems(args.systems, { provider: resolved?.provider });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  console.log(`loghub benchmark: ${specs.length} corpora, ${systems.length} systems`);
  if (resolved) console.log(`  provider: ${resolved.label}`);
  else if (args.systems.some((id) => id.includes('llm'))) console.log('  provider: none');

  const corpora = await loadCorpora(
    specs,
    {
      cacheDir: args.cacheDir,
      refresh: args.refresh,
    },
    (corpus) => {
      if (!args.quiet) {
        console.log(
          `  loaded ${corpus.name.padEnd(12)} ${String(corpus.lines.length).padStart(5)} lines  ` +
            `${corpus.annotation}`,
        );
      }
    },
  );

  const startedAt = Date.now();
  const suite = await runSuite(systems, corpora, {
    onProgress: (progress) => {
      if (args.quiet) return;
      if (progress.failure) {
        console.log(`  ✗ ${progress.system}/${progress.dataset}: ${progress.failure.reason}`);
        return;
      }
      const metrics = progress.result!.metrics;
      console.log(
        `  ${progress.system.padEnd(18)} ${progress.dataset.padEnd(12)} ` +
          `FTA ${formatPercent(metrics.fta).padStart(6)}  GA ${formatPercent(metrics.ga).padStart(6)}  ` +
          `PA ${formatPercent(metrics.pa).padStart(6)}`,
      );
    },
  });

  const ranked = [...suite.results].sort((a, b) => b.macro.fta - a.macro.fta);
  const best = ranked[0];

  // Defaulted rather than optional: a leaderboard that does not show the gap is a
  // list of numbers with no answer to "and so what".
  const sotaKey = process.env.LOG_PARSER_BENCH_SOTA ?? 'lilac';
  const sota = sotaKey ? SOTA_REFERENCES[sotaKey] : undefined;

  const leaderboard = renderLeaderboardMarkdown(suite.results, {
    title: `Loghub-2.0 — ${corpora.length} datasets, macro average (${new Date().toISOString().slice(0, 10)})`,
    baselineId: 'drain-ts-default',
    sota: sota ?? null,
    note:
      'Scored with TA-Eval-Rep conformant metrics against the published oracle ' +
      '(`EventTemplate` from the Loghub-2.0 corrected annotation). ' +
      'Deterministic systems consume zero tokens.',
  });

  const matrix = renderDatasetMatrixMarkdown(suite.results, 'fta');
  const ablation = renderAblation(suite.results);

  // One chart per published column. A leaderboard has three accuracy metrics and
  // they do not rank systems the same way: Drain groups better than UniParser and
  // parses worse, so a page that plots only FTA hides which metric the gap is in.
  const costPoints = buildCostPoints(suite.results);
  const charts = CHART_METRICS.map((metric) => ({
    metric,
    path: chartPathFor(args.svg, metric),
    svg: renderAccuracyCostChart(costPoints, {
      title: CONFIGURED_CHART_TITLE[metric],
      note: undisclosedFootnote(),
      metric,
    }),
  }));

  const report = {
    provenance: {
      commit: gitSha(),
      generatedAt: new Date().toISOString(),
      node: process.version,
      provider: resolved?.label ?? null,
      elapsedMs: Date.now() - startedAt,
      protocol: 'Content -> EventTemplate, TA-Eval-Rep metrics, macro average',
    },
    corpora: corpora.map((corpus) => ({
      name: corpus.name,
      category: corpus.category,
      annotation: corpus.annotation,
      sourceUrl: corpus.sourceUrl,
      lines: corpus.lines.length,
      oracleTemplates: new Set(corpus.oracle).size,
    })),
    systems: suite.results,
  };

  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const markdown = [
    `# Loghub-2.0 benchmark`,
    '',
    `- commit: \`${report.provenance.commit}\``,
    `- generated: ${report.provenance.generatedAt}`,
    `- provider: ${report.provenance.provider ?? 'none (deterministic only)'}`,
    `- corpora: ${corpora.length} (${corpora.reduce((sum, corpus) => sum + corpus.lines.length, 0).toLocaleString('en-US')} lines)`,
    '',
    leaderboard,
    matrix,
    ablation,
    '### Accuracy versus token cost',
    '',
    ...charts.flatMap(({ metric, path }) => [
      `#### ${CONFIGURED_CHART_TITLE[metric]}`,
      '',
      `![accuracy versus token cost, ${metric}](.${'/'}${basename(path)})`,
      '',
    ]),
  ].join('\n');

  await mkdir(dirname(args.md), { recursive: true });
  await writeFile(args.md, markdown, 'utf8');

  for (const chart of charts) {
    await mkdir(dirname(chart.path), { recursive: true });
    await writeFile(chart.path, `${chart.svg}\n`, 'utf8');
  }

  console.log('');
  console.log(leaderboard);
  if (ablation) console.log(ablation);
  console.log(`wrote ${args.out}, ${args.md} and ${charts.map((chart) => chart.path).join(', ')}`);

  const failed = suite.results.filter((result) => result.failures.length > 0);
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

  if (args.minFta !== null) {
    if (best === undefined || best.macro.fta < args.minFta) {
      console.error(
        `FTA gate failed: best ${best ? formatPercent(best.macro.fta) : 'none'} < ${formatPercent(args.minFta)}`,
      );
      process.exit(1);
    }
    console.log(
      `FTA gate passed: ${formatPercent(best.macro.fta)} >= ${formatPercent(args.minFta)}`,
    );
  }
}

/**
 * Build the ablation table when at least one ablation system ran.
 *
 * The full hybrid engine is the baseline; if it is absent the table is omitted
 * rather than rendered against a weaker reference, which would attribute the
 * difference between two unrelated systems to a single switch.
 */
function renderAblation(results: readonly SystemResult[]): string {
  const full = results.find((result) => result.system === 'engine+llm');
  if (!full) return '';

  const variants: AblationVariant[] = [];
  for (const definition of ABLATIONS) {
    const result = results.find((candidate) => candidate.system === definition.id);
    if (result) variants.push(ablationVariantFrom(result, definition.disabled));
  }
  if (variants.length === 0) return '';

  const deltas = sortByImpact(computeAblationDeltas(ablationVariantFrom(full, []), variants));
  return renderAblationMarkdown(deltas, {
    title: 'Ablation — contribution of each hybrid mechanism',
    note: '_Verdicts: `helps` means switching the mechanism off lowered FTA; `removable` means it did not move the score._',
  });
}

/**
 * Build the chart points from measured systems plus published references.
 *
 * Cost is taken from the measured ledger, never modelled: a system that spent
 * zero tokens is plotted at the left edge because it really did, and a published
 * system whose paper does not state tokens keeps `null` so the renderer draws it
 * in the "not disclosed" gutter.
 */
function buildCostPoints(results: readonly SystemResult[]): CostPoint[] {
  const measured: CostPoint[] = results
    .filter((result) => result.datasets.length > 0)
    .map((result) => ({
      name: result.label,
      kind: result.system === 'drain-ts-default' ? 'open-source' : 'ours',
      url: 'https://github.com/AgentiX-E/log-parser',
      fta: result.macro.fta,
      ga: result.macro.ga,
      pa: result.macro.pa,
      tokensPerThousandLines: result.cost.tokensPerThousandLines,
    }));

  const references: CostPoint[] = REFERENCE_POINTS.filter(
    (reference) => reference.fta !== null,
  ).map((reference) => ({ ...reference, fta: reference.fta as number }));

  return [...measured, ...references];
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
