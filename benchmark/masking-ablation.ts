/**
 * Masking-rule ablation — which rule earns its place, and which one costs.
 *
 * The conformant baseline leaves one number unexplained: Hadoop parses at PA
 * 18.9% while the published Drain run reports 61.3%, and Hadoop has the highest
 * share of sample-constant variables (65.8%). Two explanations are compatible
 * with that observation — the oracle annotates variables the parser cannot see,
 * or a masking rule destroys text the oracle keeps. This script separates them
 * by removing one rule at a time and re-measuring.
 *
 * Method:
 *   for each corpus
 *     for each variant in [full, full - RULE_1, ..., full - RULE_9, none]
 *       parse every line, re-match, score against the published oracle
 *
 * Re-matching is what a user consumes: the template table after learning, not
 * the intermediate state. No LLM is involved, so a run costs nothing and is
 * reproducible.
 *
 * Usage:
 *   npx tsx benchmark/masking-ablation.ts --datasets Hadoop,Spark
 *   npx tsx benchmark/masking-ablation.ts --out benchmark/results/masking.json
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENHANCED_MASKING_INSTRUCTIONS,
  LogParserPipeline,
  computeTemplateMetrics,
  formatPercent,
  toAbstractTemplate,
  type TemplateMetrics,
} from '@agentix-e/log-parser-core';
import type { AbstractMaskingInstruction } from '@agentix-e/drain-ts';
import { loadCorpora, selectSpecs, type LoadedCorpus } from './corpora.js';
import { drainConfigFor } from './systems.js';

export interface Variant {
  /** `full`, `none`, `-RULE`, or `order:…`. */
  readonly id: string;
  /** Instruction list to install, `undefined` meaning "leave the default chain". */
  readonly instructions: readonly AbstractMaskingInstruction[] | undefined;
}

export interface VariantResult {
  readonly dataset: string;
  readonly variant: string;
  readonly metrics: TemplateMetrics;
}

/**
 * Chain *order* variants, expressed as movements of the default chain.
 *
 * Presence of a rule is only half the policy; order is the other half, and it is
 * the half that is invisible in a diff. `order:ip-before-path` reproduces the
 * policy that shipped before the fix, so the 4.2pp of macro FTA the reorder is
 * worth stays measurable instead of becoming folklore.
 */
function orderVariants(chain: readonly AbstractMaskingInstruction[]): Variant[] {
  const without = (name: string): AbstractMaskingInstruction[] =>
    chain.filter((rule) => rule.maskName !== name);
  const path = chain.find((rule) => rule.maskName === 'PATH');
  if (path === undefined) return [];

  const ipBeforePath = [...without('PATH')];
  // Insert PATH *after* IP: the historical order, and the one that left a dangling
  // `/` in every slashed address.
  ipBeforePath.splice(ipBeforePath.findIndex((rule) => rule.maskName === 'IP') + 1, 0, path);
  return [{ id: 'order:ip-before-path', instructions: ipBeforePath }];
}

export function buildVariants(): Variant[] {
  const chain = ENHANCED_MASKING_INSTRUCTIONS;
  const variants: Variant[] = [{ id: 'full', instructions: undefined }, ...orderVariants(chain)];
  // A mask name can appear on several instructions (URI alone does), and a
  // removal variant drops every instruction with that name at once: the two
  // variants for a repeated name were byte-identical work whose results were
  // both written under the same id. Measuring each name once is the same
  // experiment with the duplicate runs removed.
  const seen = new Set<string>();
  for (const rule of chain) {
    if (seen.has(rule.maskName)) continue;
    seen.add(rule.maskName);
    variants.push({
      id: `-${rule.maskName}`,
      instructions: chain.filter((candidate) => candidate.maskName !== rule.maskName),
    });
  }
  variants.push({ id: 'none', instructions: [] });
  return variants;
}

function parseAndScore(corpus: LoadedCorpus, variant: Variant): TemplateMetrics {
  const base = drainConfigFor(corpus.name);
  const pipeline = new LogParserPipeline({
    drain:
      variant.instructions === undefined
        ? base
        : {
            ...base,
            disableMasking: false,
            extendedMasking: true,
            maskingInstructions: [...variant.instructions],
          },
  });

  pipeline.parseBatch(corpus.lines);
  const produced = corpus.lines.map((line) => {
    const matched = pipeline.match(line) ?? pipeline.parse(line);
    return toAbstractTemplate(matched.template);
  });

  return computeTemplateMetrics(corpus.oracle, produced);
}

export interface AblationArgs {
  readonly datasets: string;
  readonly out: string;
  readonly md: string;
  /** Restrict the variant list (comma-separated ids); empty = every variant. */
  readonly only: readonly string[];
  /** Child shard index; undefined means this process owns the whole run. */
  readonly shardIndex: number | undefined;
  readonly shardCount: number;
  readonly workers: number;
}

function parseInteger(flag: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new Error(`${flag} expects an integer, got ${raw}`);
  return value;
}

export function parseArgs(argv: readonly string[]): AblationArgs {
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const onlyRaw = get('--only');
  return {
    datasets: get('--datasets') ?? 'all',
    out: get('--out') ?? 'benchmark/results/masking-ablation.json',
    md: get('--md') ?? 'benchmark/results/masking-ablation.md',
    only: (onlyRaw ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== ''),
    shardIndex: parseInteger('--shard-index', get('--shard-index')),
    shardCount: parseInteger('--shard-count', get('--shard-count')) ?? 1,
    workers: parseInteger('--workers', get('--workers')) ?? 0,
  };
}

/** Variants selected by `--only`; unknown ids fail instead of silently measuring less. */
export function selectVariants(variants: readonly Variant[], only: readonly string[]): Variant[] {
  if (only.length === 0) return [...variants];
  const wanted = new Set(only);
  for (const id of wanted) {
    if (!variants.some((variant) => variant.id === id)) {
      throw new Error(`unknown variant in --only: ${id}`);
    }
  }
  return variants.filter((variant) => wanted.has(variant.id));
}

/**
 * Round-robin shard of a task list.
 *
 * Each task is one (corpus, variant) pair, and a task is assigned to exactly
 * one shard, so the union of the shards re-derives the sequential result set
 * without communicating intermediate state. Round-robin over a list whose
 * dominant cost is identical per task keeps the shards balanced to one task.
 */
export function assignShard<T>(items: readonly T[], index: number, count: number): T[] {
  if (!Number.isInteger(count) || count < 1)
    throw new Error(`shard count must be >= 1, got ${count}`);
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new Error(`shard index ${index} is outside [0, ${count})`);
  }
  return items.filter((_, position) => position % count === index);
}

/**
 * Rebuild the sequential result order from shard results.
 *
 * The published JSON used to be corpus-major; keeping that order byte-for-byte
 * is what lets a parallel run be diffed against the sequential one without a
 * normalisation step. Duplicate or missing tasks are errors: a partial merge
 * that looked complete would be a silent measurement hole.
 */
export function mergeShardResults(
  corpora: readonly string[],
  variants: readonly Variant[],
  shardResults: readonly (readonly VariantResult[])[],
): VariantResult[] {
  const byKey = new Map<string, VariantResult>();
  for (const shard of shardResults) {
    for (const entry of shard) {
      const key = `${entry.dataset}\u0000${entry.variant}`;
      if (byKey.has(key))
        throw new Error(`duplicate shard result for ${entry.dataset}/${entry.variant}`);
      byKey.set(key, entry);
    }
  }
  const merged: VariantResult[] = [];
  for (const corpus of corpora) {
    for (const variant of variants) {
      const entry = byKey.get(`${corpus}\u0000${variant.id}`);
      if (entry === undefined) {
        throw new Error(`missing shard result for ${corpus}/${variant.id}`);
      }
      merged.push(entry);
    }
  }
  if (merged.length !== byKey.size) {
    throw new Error(
      `unexpected shard results: ${byKey.size - merged.length} outside the requested set`,
    );
  }
  return merged;
}

function renderMarkdown(results: readonly VariantResult[], datasets: readonly string[]): string {
  const variants = [...new Set(results.map((entry) => entry.variant))];
  const lines: string[] = [];
  lines.push('## Per-dataset FTA by masking variant');
  lines.push('');
  lines.push(`| Dataset | ${variants.join(' | ')} |`);
  lines.push(`|---|${variants.map(() => '---').join('|')}|`);
  for (const dataset of datasets) {
    const cells = variants.map((variant) => {
      const found = results.find((entry) => entry.dataset === dataset && entry.variant === variant);
      return found ? formatPercent(found.metrics.fta) : '—';
    });
    lines.push(`| ${dataset} | ${cells.join(' | ')} |`);
  }
  lines.push('');

  // Ranking: mean FTA loss when the rule is removed, over the corpora measured.
  const full = results.filter((entry) => entry.variant === 'full');
  const ranked = variants
    .filter((variant) => variant !== 'full')
    .map((variant) => {
      const losses = full.map((entry) => {
        const candidate = results.find(
          (other) => other.dataset === entry.dataset && other.variant === variant,
        );
        return candidate ? entry.metrics.fta - candidate.metrics.fta : 0;
      });
      const mean = losses.reduce((sum, value) => sum + value, 0) / Math.max(losses.length, 1);
      return { variant, mean };
    })
    .sort((a, b) => b.mean - a.mean);

  lines.push('### What each rule is worth (mean FTA change when removed)');
  lines.push('');
  lines.push('| Variant | ΔFTA vs full | Verdict |');
  lines.push('|---|---|---|');
  for (const entry of ranked) {
    const verdict = entry.variant.startsWith('order:')
      ? entry.mean > 0
        ? 'deferred order costs accuracy'
        : 'deferred order helps'
      : Math.abs(entry.mean) < 0.001
        ? 'no effect'
        : entry.mean > 0
          ? 'rule helps'
          : 'rule hurts';
    lines.push(`| ${entry.variant} | ${formatPercent(entry.mean)} | ${verdict} |`);
  }
  lines.push('');
  return lines.join('\n');
}

interface VariantTask {
  readonly corpus: LoadedCorpus;
  readonly variant: Variant;
}

function allTasks(corpora: readonly LoadedCorpus[], variants: readonly Variant[]): VariantTask[] {
  const tasks: VariantTask[] = [];
  for (const corpus of corpora) {
    for (const variant of variants) tasks.push({ corpus, variant });
  }
  return tasks;
}

function scoreTasks(tasks: readonly VariantTask[]): VariantResult[] {
  return tasks.map(({ corpus, variant }) => ({
    dataset: corpus.name,
    variant: variant.id,
    metrics: parseAndScore(corpus, variant),
  }));
}

/** One child process scoring a round-robin shard and writing its raw results. */
async function runChildShard(
  args: AblationArgs,
  scriptPath: string,
  index: number,
  count: number,
  shardOut: string,
): Promise<void> {
  const childArgs = [
    '--import',
    'tsx',
    scriptPath,
    '--datasets',
    args.datasets,
    '--out',
    shardOut,
    '--shard-index',
    String(index),
    '--shard-count',
    String(count),
  ];
  if (args.only.length > 0) childArgs.push('--only', args.only.join(','));

  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, childArgs, { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`masking shard ${index}/${count} failed with code ${code ?? signal}`));
    });
  });
}

async function parallelResults(
  args: AblationArgs,
  corpora: readonly LoadedCorpus[],
  variants: readonly Variant[],
  workers: number,
): Promise<VariantResult[]> {
  const scriptPath = fileURLToPath(import.meta.url);
  const directory = await mkdtemp(join(tmpdir(), 'masking-ablation-'));
  try {
    const shardFiles = Array.from({ length: workers }, (_, index) =>
      join(directory, `shard-${index}.json`),
    );
    await Promise.all(
      shardFiles.map((file, index) => runChildShard(args, scriptPath, index, workers, file)),
    );
    const shards: VariantResult[][] = [];
    for (const file of shardFiles) {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as { results: VariantResult[] };
      shards.push(parsed.results);
    }
    return mergeShardResults(
      corpora.map((corpus) => corpus.name),
      variants,
      shards,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const specs = selectSpecs(args.datasets);
  const shard = args.shardIndex !== undefined;
  const corpora = await loadCorpora(
    specs,
    { cacheDir: '.cache/loghub' },
    shard
      ? undefined
      : (corpus) => console.log(`  loaded ${corpus.name} ${corpus.lines.length} lines`),
  );

  const variants = selectVariants(buildVariants(), args.only);
  const tasks = allTasks(corpora, variants);

  if (shard) {
    const assigned = assignShard(tasks, args.shardIndex!, args.shardCount);
    const results = scoreTasks(assigned);
    await mkdir(dirname(args.out), { recursive: true });
    await writeFile(args.out, `${JSON.stringify({ results }, null, 2)}\n`, 'utf8');
    return;
  }

  const requested = args.workers > 0 ? args.workers : Math.min(availableParallelism(), 8);
  const workers = Math.min(requested, tasks.length);
  const results =
    workers > 1 ? await parallelResults(args, corpora, variants, workers) : scoreTasks(tasks);

  for (const corpus of corpora) {
    const full = results.find((entry) => entry.dataset === corpus.name && entry.variant === 'full');
    const none = results.find((entry) => entry.dataset === corpus.name && entry.variant === 'none');
    const fullCell = full ? formatPercent(full.metrics.fta).padStart(6) : '     —';
    const paCell = full ? formatPercent(full.metrics.pa).padStart(6) : '     —';
    const noneCell = none ? formatPercent(none.metrics.fta) : '—';
    console.log(
      `  ${corpus.name.padEnd(12)} full FTA ${fullCell} PA ${paCell}   no masking FTA ${noneCell}`,
    );
  }

  const markdown = [
    '# Masking-rule ablation',
    '',
    `- corpora: ${corpora.length}`,
    `- variants: ${variants.map((variant) => variant.id).join(', ')}`,
    '',
    renderMarkdown(
      results,
      corpora.map((corpus) => corpus.name),
    ),
  ].join('\n');

  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, `${JSON.stringify({ variants, results }, null, 2)}\n`, 'utf8');
  await mkdir(dirname(args.md), { recursive: true });
  await writeFile(args.md, markdown, 'utf8');

  console.log('');
  console.log(
    renderMarkdown(
      results,
      corpora.map((corpus) => corpus.name),
    ),
  );
  console.log(`wrote ${args.out} and ${args.md}`);
}

// Importing this module (tests read its pure helpers) must not start a run: only
// the process whose entry script is this file executes `main`.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
