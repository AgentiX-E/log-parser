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

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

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

interface Variant {
  /** `full`, `none`, `-RULE`, or `order:…`. */
  readonly id: string;
  /** Instruction list to install, `undefined` meaning "leave the default chain". */
  readonly instructions: readonly AbstractMaskingInstruction[] | undefined;
}

interface VariantResult {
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

function buildVariants(): Variant[] {
  const chain = ENHANCED_MASKING_INSTRUCTIONS;
  const variants: Variant[] = [{ id: 'full', instructions: undefined }, ...orderVariants(chain)];
  for (const rule of chain) {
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

function parseArgs(argv: readonly string[]): { datasets: string; out: string; md: string } {
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  return {
    datasets: get('--datasets') ?? 'all',
    out: get('--out') ?? 'benchmark/results/masking-ablation.json',
    md: get('--md') ?? 'benchmark/results/masking-ablation.md',
  };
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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const specs = selectSpecs(args.datasets);
  const corpora = await loadCorpora(specs, { cacheDir: '.cache/loghub' }, (corpus) => {
    console.log(`  loaded ${corpus.name} ${corpus.lines.length} lines`);
  });

  const variants = buildVariants();
  const results: VariantResult[] = [];
  for (const corpus of corpora) {
    for (const variant of variants) {
      const metrics = parseAndScore(corpus, variant);
      results.push({ dataset: corpus.name, variant: variant.id, metrics });
    }
    const full = results.find((entry) => entry.dataset === corpus.name && entry.variant === 'full');
    const none = results.find((entry) => entry.dataset === corpus.name && entry.variant === 'none');
    console.log(
      `  ${corpus.name.padEnd(12)} full FTA ${formatPercent(full!.metrics.fta).padStart(6)} ` +
        `PA ${formatPercent(full!.metrics.pa).padStart(6)}   no masking FTA ${formatPercent(none!.metrics.fta)}`,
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

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
