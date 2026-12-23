/**
 * Rare-group stratification of a measured parser.
 *
 * Loghub-2.0 is long-tailed: the published macro number is dominated by the few
 * templates that own almost every line, so a parser can read well overall and still
 * be wrong on every rare event. TRAIL/TAILOR (arXiv 2609.25261) defines a rare group
 * as an oracle template with fewer than five instances and shows parsers degrade on
 * exactly those groups. This script applies that cut to the same TA-Eval-Rep metrics
 * the benchmark already reports, per corpus, then macro-averages the two strata.
 *
 * It is observability only: no template is changed and no token is spent. It exists
 * to answer one question with data rather than intuition — how much of our error is
 * hidden in the five-percent of lines that the macro average cannot see?
 *
 * Usage:
 *   npx tsx benchmark/rare-group.ts --systems engine --datasets all \
 *     --json benchmark/results/rare-group.json --md benchmark/results/rare-group.md
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeStratifiedMetrics,
  partitionByRarity,
  type StratifiedMetrics,
  type TemplateMetrics,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';
import { resolveProvider, resolveReflectionProvider } from './provider.js';

interface CliArgs {
  readonly datasets: string;
  readonly systems: readonly string[];
  readonly out: string;
  readonly md: string;
}

function parseArgs(): CliArgs {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    datasets: get('--datasets') ?? 'all',
    systems: (get('--systems') ?? 'engine')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    out: get('--json') ?? get('--out') ?? 'benchmark/results/rare-group.json',
    md: get('--md') ?? 'benchmark/results/rare-group.md',
  };
}

interface CorpusRarity {
  readonly dataset: string;
  readonly rareGroups: number;
  readonly frequentGroups: number;
  readonly rareLines: number;
  readonly totalLines: number;
  readonly rare: TemplateMetrics;
  readonly frequent: TemplateMetrics;
  readonly rareWrongLines: number;
  readonly frequentWrongLines: number;
}

interface SystemRarity {
  readonly system: string;
  readonly label: string;
  readonly corpora: readonly CorpusRarity[];
  readonly macro: {
    readonly rare: TemplateMetrics;
    readonly frequent: TemplateMetrics;
    readonly rareGroups: number;
    readonly frequentGroups: number;
    readonly rareLines: number;
    readonly totalLines: number;
    readonly rareWrongLines: number;
    readonly frequentWrongLines: number;
    /** Corpora that actually contain at least one line of each stratum. */
    readonly rareCorpora: number;
    readonly frequentCorpora: number;
  };
}

function meanMetric(rows: readonly TemplateMetrics[], key: keyof TemplateMetrics): number {
  if (rows.length === 0) return 0;
  return rows.reduce((sum, row) => sum + (row[key] as number), 0) / rows.length;
}

/**
 * Macro average over the corpora that have lines in the stratum.
 *
 * A corpus with an empty stratum has no accuracy to average: `computeStratifiedMetrics`
 * returns zeros for it, and averaging those zeros in made Apache (which has no rare
 * group at all) read as a 0% corpus and dragged the 16-corpus rare mean down by ~6pp.
 * The empty stratum is reported separately through `rareCorpora`/`frequentCorpora`;
 * it is absent by construction, not wrong.
 */
export function macroOf(rows: readonly TemplateMetrics[]): TemplateMetrics {
  const populated = rows.filter((row) => row.totalLines > 0);
  const keys: readonly (keyof TemplateMetrics)[] = [
    'ga',
    'fga',
    'pa',
    'pta',
    'rta',
    'fta',
    'accurateEvents',
    'accurateTemplates',
    'correctParsedTemplates',
    'totalLines',
    'groundTruthTemplates',
    'parsedTemplates',
  ];
  const out: Record<string, number> = {};
  for (const key of keys) out[key] = meanMetric(populated, key);
  return out as unknown as TemplateMetrics;
}

/**
 * Wrong lines split by the rarity of their oracle group.
 *
 * `computeStratifiedMetrics` scores rare groups at template granularity; this counts
 * the lines behind them, which is what tells whether the long tail can still move the
 * published number or is already sitting on the annotation ceiling.
 */
export function wrongByStratum(
  oracle: readonly string[],
  parsed: readonly string[],
): { readonly rare: number; readonly frequent: number } {
  if (oracle.length !== parsed.length) {
    throw new Error(`misaligned inputs: ${oracle.length} vs ${parsed.length}`);
  }
  const { rare, frequent } = partitionByRarity(oracle);
  let rareWrong = 0;
  let frequentWrong = 0;
  for (const index of rare) if (oracle[index] !== parsed[index]) rareWrong += 1;
  for (const index of frequent) if (oracle[index] !== parsed[index]) frequentWrong += 1;
  return { rare: rareWrong, frequent: frequentWrong };
}

function percent(x: number): string {
  return `${(x * 100).toFixed(2)}%`;
}

function render(systems: readonly SystemRarity[]): string {
  const lines: string[] = [
    '# Rare-group stratification (TAILOR cut: oracle template < 5 instances)',
    '',
    'The published macro average is line-weighted and dominated by frequent templates.',
    'Here the same TA-Eval-Rep metrics are computed separately on rare and frequent',
    'oracle groups. Each cell is a macro average over the corpora that have lines in',
    'that stratum (a corpus with no rare group is reported as `—`, never averaged in as',
    '0%). Read-only: no template is changed, zero tokens spent.',
    '',
  ];
  for (const s of systems) {
    const m = s.macro;
    lines.push(`## ${s.label}`, '');
    lines.push('| Stratum | GA | PA | PTA | RTA | FTA | oracle groups | lines |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
    lines.push(
      `| rare (<5) | ${percent(m.rare.ga)} | ${percent(m.rare.pa)} | ${percent(m.rare.pta)} | ${percent(m.rare.rta)} | ${percent(m.rare.fta)} | ${m.rareGroups} | ${m.rareLines} |`,
    );
    lines.push(
      `| frequent (≥5) | ${percent(m.frequent.ga)} | ${percent(m.frequent.pa)} | ${percent(m.frequent.pta)} | ${percent(m.frequent.rta)} | ${percent(m.frequent.fta)} | ${m.frequentGroups} | ${m.totalLines - m.rareLines} |`,
    );
    lines.push(
      `| gap (frequent − rare FTA) | | | | | ${((m.frequent.fta - m.rare.fta) * 100).toFixed(2)}pp | | |`,
    );
    lines.push('');
    lines.push(
      `Rare macro covers ${m.rareCorpora} corpora with rare lines (${16 - m.rareCorpora} without a rare group are excluded);`,
      `frequent macro covers ${m.frequentCorpora}. Of the wrong lines, **${m.rareWrongLines} are rare-group lines and ${m.frequentWrongLines} frequent**.`,
    );
    lines.push('');
    lines.push('| Corpus | rare groups | rare lines | rare FTA | frequent FTA |');
    lines.push('|---|---:|---:|---:|---:|');
    for (const c of s.corpora) {
      const rareCell = c.rareLines === 0 ? '—' : percent(c.rare.fta);
      lines.push(
        `| ${c.dataset} | ${c.rareGroups} | ${c.rareLines} | ${rareCell} | ${percent(c.frequent.fta)} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs();
  const specs = selectSpecs(args.datasets);
  const resolved = resolveProvider();
  const reflection = resolveReflectionProvider();
  const systems = buildSystems(args.systems, {
    provider: resolved?.provider,
    reflectionProvider: reflection?.provider,
  });
  const corpora = await loadCorpora(specs, { cacheDir: '.cache/loghub' });

  const all: SystemRarity[] = [];
  for (const system of systems) {
    const perCorpus: CorpusRarity[] = [];
    for (const corpus of corpora) {
      const run = await system.run(corpus);
      if (run.templates.length !== corpus.lines.length) {
        throw new Error(`${system.id}/${corpus.name}: misaligned templates`);
      }
      const strat: StratifiedMetrics = computeStratifiedMetrics(corpus.oracle, run.templates);
      const wrong = wrongByStratum(corpus.oracle, run.templates);
      perCorpus.push({
        dataset: corpus.name,
        rareGroups: strat.rareGroups,
        frequentGroups: strat.frequentGroups,
        rareLines: strat.rare.totalLines,
        totalLines: strat.overall.totalLines,
        rare: strat.rare,
        frequent: strat.frequent,
        rareWrongLines: wrong.rare,
        frequentWrongLines: wrong.frequent,
      });
    }
    all.push({
      system: system.id,
      label: system.label,
      corpora: perCorpus,
      macro: {
        rare: macroOf(perCorpus.map((c) => c.rare)),
        frequent: macroOf(perCorpus.map((c) => c.frequent)),
        rareGroups: perCorpus.reduce((s, c) => s + c.rareGroups, 0),
        frequentGroups: perCorpus.reduce((s, c) => s + c.frequentGroups, 0),
        rareLines: perCorpus.reduce((s, c) => s + c.rareLines, 0),
        totalLines: perCorpus.reduce((s, c) => s + c.totalLines, 0),
        rareWrongLines: perCorpus.reduce((s, c) => s + c.rareWrongLines, 0),
        frequentWrongLines: perCorpus.reduce((s, c) => s + c.frequentWrongLines, 0),
        rareCorpora: perCorpus.filter((c) => c.rareLines > 0).length,
        frequentCorpora: perCorpus.filter((c) => c.totalLines - c.rareLines > 0).length,
      },
    });
  }

  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, `${JSON.stringify({ systems: all }, null, 2)}\n`, 'utf8');
  await mkdir(dirname(args.md), { recursive: true });
  await writeFile(args.md, render(all), 'utf8');
  console.log(render(all));
}

// Importing this module (tests read its pure helpers) must not start a run.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
