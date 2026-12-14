/**
 * What the control plane's repair rules do to a *correct* answer.
 *
 * `PostProcessor.correct` runs eleven rules over every model answer before the
 * adoption gate sees it. The rules come from LogBatcher's `postprocess.py`, where
 * they exist to repair an answer that does not describe its own lines. Applied to
 * an answer that already does, a repair can only make it different.
 *
 * This harness measures that directly: for every corpus line, the line's own
 * annotation is handed to `correct` as if a model had written it, with up to three
 * of its siblings as the evidence. Anything that comes back changed is a rule that
 * fires on a perfect answer — and the number of lines it touches is what that rule
 * costs the ceiling of the whole model-driven path.
 *
 * It is a *ceiling* measurement, not a score: a rule that fires on gold may still
 * earn its place on a noisy answer. What it cannot do is earn it here, and a rule
 * that has no case where it helps is a rule that only charges.
 *
 * Usage: `npx tsx benchmark/postprocess-ablation.ts [--datasets all]`
 */
import { PostProcessor } from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';

interface DatasetLedger {
  readonly dataset: string;
  readonly lines: number;
  readonly changed: number;
  readonly byRule: Readonly<Record<string, number>>;
}

function argv(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** Three members of the same family, in corpus order, as the evidence. */
function samplesFor(lines: readonly string[], gold: readonly string[], index: number): string[] {
  const samples = [lines[index]!];
  for (let other = 0; other < lines.length && samples.length < 3; other++) {
    if (other === index || gold[other] !== gold[index]) continue;
    samples.push(lines[other]!);
  }
  return samples;
}

const specs = selectSpecs(argv('datasets') ?? 'all');
const corpora = await loadCorpora(specs, { cacheDir: '.cache/loghub' });

const examples = new Map<string, string[]>();
const ledgers: DatasetLedger[] = [];
const totals = new Map<string, number>();

for (const corpus of corpora) {
  const byRule = new Map<string, number>();
  let changed = 0;
  // A template is the unit the score is computed over, so one report per distinct
  // annotation is enough to describe the whole family it stands for.
  const seen = new Set<string>();

  for (let index = 0; index < corpus.lines.length; index++) {
    const gold = corpus.oracle[index]!;
    if (seen.has(gold)) continue;
    seen.add(gold);

    const samples = samplesFor(corpus.lines, corpus.oracle, index);
    const result = PostProcessor.correct(gold, samples);
    if (result.template === gold) continue;

    changed += 1;
    const label = result.rulesApplied.join('+') || 'unreported';
    if ((examples.get(label)?.length ?? 0) < 3) {
      const list = examples.get(label) ?? [];
      list.push(`${corpus.name}: ${gold}\n      -> ${result.template}`);
      examples.set(label, list);
    }
    byRule.set(label, (byRule.get(label) ?? 0) + 1);
    totals.set(label, (totals.get(label) ?? 0) + 1);
  }

  ledgers.push({
    dataset: corpus.name,
    lines: corpus.lines.length,
    changed,
    byRule: Object.fromEntries(byRule),
  });
}

const width = Math.max(...ledgers.map((entry) => entry.dataset.length));
console.log(`| ${'Dataset'.padEnd(width)} | Annotations changed | Rules |`);
console.log(`| ${'-'.repeat(width)} | ---: | --- |`);
for (const entry of ledgers) {
  const rules = Object.entries(entry.byRule)
    .map(([rule, count]) => `${rule}×${count}`)
    .join(', ');
  console.log(
    `| ${entry.dataset.padEnd(width)} | ${String(entry.changed).padStart(19)} | ${rules} |`,
  );
}

console.log('\nExamples per rule label:');
for (const [label, list] of examples) {
  console.log(`\n[${label}]`);
  for (const example of list) console.log(`  ${example}`);
}

console.log('\nRules that fire on a correct answer, by number of distinct annotations:');
for (const [rule, count] of [...totals].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(count).padStart(5)}  ${rule}`);
}
