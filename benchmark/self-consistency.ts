/**
 * Self-consistency: does a template still account for the line it came from?
 *
 * This is the engine's most basic promise. A template is the *shape* of an event, so
 * every line of that event must satisfy it — otherwise the cluster contains a line its
 * own template denies, the memory cannot match it back, and the "event" is a fiction
 * that happens to share a bucket.
 *
 * The property is worth a standing gate rather than a test because two mechanisms
 * write templates from evidence and can over-specify: frame completion keeps a literal
 * only some members carry, and review keeps a literal only some samples show. Both are
 * gated against their own cluster, and this measures whether the gates hold across
 * every corpus instead of trusting them.
 *
 * It computes no accuracy of its own — that is `loghub-benchmark.ts` — so it cannot
 * become a second, disagreeing definition of correctness.
 *
 * Usage:
 *   npx tsx benchmark/self-consistency.ts --datasets all --max-failures 0 \
 *     --md benchmark/results/self-consistency.md
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  DrainDataPlane,
  LogParserPipeline,
  TemplateRegex,
  hasRunToken,
  type DrainDataPlaneConfig,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { drainConfigFor } from './systems.js';

/** One corpus's verdict. */
interface CorpusVerdict {
  readonly dataset: string;
  readonly lines: number;
  /** Lines whose template does not match them. */
  readonly failures: number;
  /** Lines with no template at all. */
  readonly unmatched: number;
  /** First few failing pairs, for a reader who needs to see one. */
  readonly samples: readonly { readonly line: string; readonly template: string }[];
}

/** Parse the flags this tool understands. */
function flag(name: string, fallback?: string): string | undefined {
  const argv = process.argv.slice(2);
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : fallback;
}

async function main(): Promise<void> {
  const selector = flag('--datasets', 'all')!;
  const maxFailures = Number(flag('--max-failures', '0'));
  const mdPath = flag('--md', 'benchmark/results/self-consistency.md')!;
  const jsonPath = flag('--json', mdPath.replace(/\.md$/, '.json'))!;
  const cacheDir = flag('--cache-dir', '.cache/loghub')!;

  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });
  const verdicts: CorpusVerdict[] = [];

  for (const corpus of corpora) {
    const config: DrainDataPlaneConfig = drainConfigFor(corpus.name);
    const pipeline = new LogParserPipeline({ drain: config });
    pipeline.parseBatch(corpus.lines);

    // Masking is stateless: the same chain over the same line yields the same tokens,
    // which is what lets a twin data plane reproduce the text a cluster was built from
    // without reaching into the pipeline's private state.
    const plane = new DrainDataPlane(config);

    let failures = 0;
    let unmatched = 0;
    const samples: { line: string; template: string }[] = [];

    for (const line of corpus.lines) {
      const matched = pipeline.match(line);
      if (matched === null) {
        unmatched++;
        continue;
      }
      const matcher = new TemplateRegex(matched.template, {
        lexicon: pipeline.placeholderLexicon,
      });
      // A run template validates each placeholder *type* against the token it covers, so
      // it has to be read against the line itself: the masked text substitutes `<NUM>`
      // for the value, and `<NUM>` is not a number. Every other template is asked through
      // the loose tier, where a placeholder stands for any token, and there the masked
      // text is the right witness — it is the text the cluster was built from.
      const text = hasRunToken(matched.template)
        ? plane.normalize(line)
        : plane.maskedTokens(line).join(' ');
      if (matcher.matchLoose(text)) continue;

      failures++;
      if (samples.length < 3) samples.push({ line, template: matched.template });
    }

    verdicts.push({
      dataset: corpus.name,
      lines: corpus.lines.length,
      failures,
      unmatched,
      samples,
    });
  }

  const totalFailures = verdicts.reduce((sum, v) => sum + v.failures, 0);
  const totalUnmatched = verdicts.reduce((sum, v) => sum + v.unmatched, 0);
  const totalLines = verdicts.reduce((sum, v) => sum + v.lines, 0);

  const lines: string[] = [];
  lines.push('# Self-consistency — every line satisfies its own template', '');
  lines.push(
    'A template that a member of its own cluster contradicts is not a shape of that event.',
    '',
  );
  lines.push('| Dataset | Lines | Fails | Unmatched |');
  lines.push('|---|---|---|---|');
  for (const v of verdicts) {
    lines.push(`| ${v.dataset} | ${v.lines} | ${v.failures} | ${v.unmatched} |`);
  }
  lines.push(`| **All** | ${totalLines} | ${totalFailures} | ${totalUnmatched} |`, '');
  for (const v of verdicts) {
    if (v.samples.length === 0) continue;
    lines.push(`## ${v.dataset} — worst ${v.samples.length}`, '');
    lines.push('| Template | Line |');
    lines.push('|---|---|');
    for (const sample of v.samples) {
      lines.push(`| \`${sample.template}\` | \`${sample.line}\` |`);
    }
    lines.push('');
  }
  const markdown = lines.join('\n');

  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, markdown, 'utf8');
  await writeFile(
    jsonPath,
    JSON.stringify({ corpora: verdicts, totalFailures, totalUnmatched, totalLines }, null, 2),
    'utf8',
  );
  process.stdout.write(`${markdown}\nwrote ${mdPath} and ${jsonPath}\n`);

  if (totalFailures > maxFailures) {
    process.stderr.write(
      `\nself-consistency: ${totalFailures} line(s) do not satisfy their own template ` +
        `(limit ${maxFailures})\n`,
    );
    process.exitCode = 1;
  }
}

await main();
