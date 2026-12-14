/**
 * Of the lines the engine gets wrong, how many could *any* parser get right?
 *
 * `token-ceiling.ts` answers the question for every line. This answers it for the ones
 * that are actually being lost, which is the number that decides where the next
 * mechanism should go: a wrong line the annotation makes unreachable is a ceiling, and a
 * wrong line that is reachable is a bug the engine can still fix. The two are worth
 * separating before any promise of "we are behind" is made.
 *
 * A line is reachable when the oracle template can be laid over the line's own tokens
 * without inventing or dropping text, one wildcard per token (`boundOfLine`, the same
 * function the ceiling is built on). The count of reachable-but-wrong lines is therefore
 * an upper bound on what one more reading could win, and the families it prints are the
 * candidates in order of size.
 *
 * Zero tokens, zero network.
 *
 * Usage:
 *   npx tsx benchmark/reachability.ts --datasets all \
 *     --md benchmark/results/reachability.md \
 *     --json benchmark/results/reachability.json
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  boundOfLine,
  classifyDivergence,
  computeTemplateMetrics,
  emptyKindCounts,
  tokensOf,
  type DivergenceKind,
} from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

/** One family of wrong lines: one oracle template, and what it would take to reach it. */
interface Family {
  readonly oracle: string;
  readonly parsed: string;
  readonly lines: number;
  /** How many of those lines a template that covers one token at a time could produce. */
  readonly reachable: number;
}

/** One corpus's ledger. */
interface CorpusLedger {
  readonly dataset: string;
  readonly lines: number;
  readonly pa: number;
  readonly fta: number;
  readonly wrongLines: number;
  readonly reachableLines: number;
  /** Wrong lines per error kind, and how many of each kind sit inside the ceiling. */
  readonly kinds: Readonly<
    Record<DivergenceKind, { readonly wrong: number; readonly reachable: number }>
  >;
  /**
   * The `shape` kind, split by *why* no token-level parser can produce the annotation.
   *
   * `shape` says the two templates disagree about how many tokens the event has, which is
   * all the ceiling needs and less than a reader needs. Three mechanisms produce it, and
   * they are different findings:
   *
   * - `packedToken` — an oracle token carries two or more wildcards (`at <*>:<*>:<*>` for
   *   a date and a time). The annotation writes several values inside one token, which no
   *   one-wildcard-per-token reading can imitate. The largest class by far.
   * - `widerWildcard` — the annotation has fewer tokens than the line because one wildcard
   *   covers several of the line's tokens (`lifetime <*>` over `lifetime 00:01`). The text
   *   is not lost, it is *grouped*: a reading with one wildcard per token cannot reproduce
   *   the grouping, which is why this class is also outside the ceiling.
   * - `inventedText` — the annotation has more tokens than the line. Counted so that the
   *   claim "the annotation never invents" is measured rather than assumed.
   */
  readonly shape: {
    readonly packedToken: number;
    readonly widerWildcard: number;
    readonly inventedText: number;
  };
  readonly families: readonly Family[];
}

function flag(argv: readonly string[], name: string, fallback: string): string {
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const selector = flag(argv, '--datasets', 'all');
  const systemId = flag(argv, '--systems', 'engine');
  const mdPath = flag(argv, '--md', 'benchmark/results/reachability.md');
  const jsonPath = flag(argv, '--json', mdPath.replace(/\.md$/, '.json'));
  const cacheDir = flag(argv, '--cache-dir', '.cache/loghub');
  const topN = Number(flag(argv, '--top', '6'));

  const [system] = buildSystems([systemId]);
  if (system === undefined) throw new Error(`unknown system: ${systemId}`);

  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });
  const ledgers: CorpusLedger[] = [];

  for (const corpus of corpora) {
    const parsed = await system.run(corpus);
    const metrics = computeTemplateMetrics(corpus.oracle, parsed.templates);
    const families = new Map<string, { lines: number; reachable: number }>();
    const kinds: Record<DivergenceKind, { wrong: number; reachable: number }> = {
      shape: { wrong: 0, reachable: 0 },
      'over-mask': { wrong: 0, reachable: 0 },
      'under-mask': { wrong: 0, reachable: 0 },
      literal: { wrong: 0, reachable: 0 },
    };
    const shape = { packedToken: 0, widerWildcard: 0, inventedText: 0 };
    let wrongLines = 0;
    let reachableLines = 0;

    for (let index = 0; index < corpus.lines.length; index += 1) {
      const produced = parsed.templates[index]!;
      const oracle = corpus.oracle[index]!;
      if (produced === oracle) continue;
      wrongLines += 1;
      const reachable = boundOfLine(corpus.lines[index]!, oracle, 'token') === null;
      if (reachable) reachableLines += 1;
      const kind = classifyDivergence(produced, oracle).kind;
      if (kind === 'shape') {
        const lineTokens = tokensOf(corpus.lines[index]!).length;
        const oracleTokens = tokensOf(oracle);
        const packed = oracleTokens.some((token) => (token.match(/<\*>/g)?.length ?? 0) >= 2);
        if (packed) shape.packedToken += 1;
        else if (oracleTokens.length < lineTokens) shape.widerWildcard += 1;
        else if (oracleTokens.length > lineTokens) shape.inventedText += 1;
      }
      kinds[kind].wrong += 1;
      if (reachable) kinds[kind].reachable += 1;
      const key = `${oracle}\u0000${produced}`;
      const entry = families.get(key) ?? { lines: 0, reachable: 0 };
      entry.lines += 1;
      if (reachable) entry.reachable += 1;
      families.set(key, entry);
    }

    const top = [...families.entries()]
      .map(([key, entry]) => {
        const [oracle, produced] = key.split('\u0000');
        return {
          oracle: oracle!,
          parsed: produced!,
          lines: entry.lines,
          reachable: entry.reachable,
        };
      })
      .sort((left, right) => right.reachable - left.reachable || right.lines - left.lines)
      .slice(0, topN);

    ledgers.push({
      dataset: corpus.name,
      lines: corpus.lines.length,
      pa: metrics.pa,
      fta: metrics.fta,
      wrongLines,
      reachableLines,
      kinds,
      shape,
      families: top,
    });
    process.stderr.write(
      `${corpus.name}: wrong ${wrongLines} / reachable ${reachableLines} ` +
        `(PA ${percent(metrics.pa)})\n`,
    );
  }

  const totalLines = ledgers.reduce((sum, entry) => sum + entry.lines, 0);
  const totalWrong = ledgers.reduce((sum, entry) => sum + entry.wrongLines, 0);
  const totalReachable = ledgers.reduce((sum, entry) => sum + entry.reachableLines, 0);
  const kinds = emptyKindCounts();
  const reachableKinds = emptyKindCounts();
  const shape = { packedToken: 0, widerWildcard: 0, inventedText: 0 };
  for (const entry of ledgers) {
    for (const kind of Object.keys(kinds) as DivergenceKind[]) {
      kinds[kind] += entry.kinds[kind].wrong;
      reachableKinds[kind] += entry.kinds[kind].reachable;
    }
    shape.packedToken += entry.shape.packedToken;
    shape.widerWildcard += entry.shape.widerWildcard;
    shape.inventedText += entry.shape.inventedText;
  }
  const report = {
    system: system.id,
    totalLines,
    totalWrong,
    totalReachable,
    kinds,
    reachableKinds,
    shape,
    corpora: ledgers,
  };

  const lines: string[] = [];
  lines.push('# Reachability of the lines still lost', '');
  lines.push(
    `System \`${system.id}\`. A wrong line is **reachable** when its oracle template can be laid`,
    "over the line's own tokens, one wildcard per token — the class this engine is in. The",
    'remaining ones need an annotation no member line satisfies: text dropped, text invented, or',
    'a field narrower than the line.',
    '',
  );
  lines.push('| Dataset | Wrong | Reachable | PA | FTA |');
  lines.push('|---|---:|---:|---:|---:|');
  for (const entry of ledgers) {
    lines.push(
      `| ${entry.dataset} | ${entry.wrongLines} | ${entry.reachableLines} | ` +
        `${percent(entry.pa)} | ${percent(entry.fta)} |`,
    );
  }
  lines.push(
    `| **All** | **${totalWrong}** | **${totalReachable}** | | |`,
    '',
    `**${totalReachable} of ${totalWrong} wrong lines (${percent(totalWrong === 0 ? 0 : totalReachable / totalWrong)}) are reachable.**`,
    '',
    '## Where the ceiling falls, by error kind',
    '',
    'The taxonomy and the ceiling answer different questions, and this cross-tab is what turns',
    '"we are 0.4pp behind" into a list. A kind that is entirely outside the ceiling is an',
    'annotation the engine cannot reach; a kind entirely inside it is a masking question.',
    '',
    '| Kind | Wrong | Reachable |',
    '|---|---:|---:|',
  );
  for (const kind of Object.keys(kinds) as DivergenceKind[]) {
    lines.push(`| \`${kind}\` | ${kinds[kind]} | ${reachableKinds[kind]} |`);
  }
  lines.push(
    '',
    '### Why `shape` is out of reach',
    '',
    'A `shape` line is one where the two templates disagree about how many tokens the event',
    'has. Which mechanism produced that is the difference between an annotation writing its',
    'values *finer* than a token and one writing them *wider* than a token. Both are outside',
    'the ceiling, and neither is a defect in the engine — but only the first can be mimicked',
    'by a rule, and knowing which is which is what makes the remaining plan honest:',
    '',
    '| Mechanism | Lines | What it means |',
    '|---|---:|---|',
    `| several wildcards in one token | ${shape.packedToken} | \`at <*>:<*>:<*>\` is a date and a time written as one token — imitable only by breaking the token model |`,
    `| one wildcard over several tokens | ${shape.widerWildcard} | \`lifetime <*>\` over \`lifetime 00:01\`: the annotation groups tokens a one-wildcard-per-token reading keeps apart |`,
    `| text the annotation invented | ${shape.inventedText} | the template has tokens no member line writes |`,
    '',
    '## The largest reachable families',
    '',
  );
  const reachableFamilies = ledgers
    .flatMap((entry) =>
      entry.families
        .filter((family) => family.reachable > 0)
        .map((family) => ({ dataset: entry.dataset, ...family })),
    )
    .sort((left, right) => right.reachable - left.reachable)
    .slice(0, 12);
  if (reachableFamilies.length === 0) {
    lines.push('_None: every wrong line needs an annotation no member line satisfies._', '');
  } else {
    lines.push('| Corpus | Lines | Reachable | Oracle | Parsed |');
    lines.push('|---|---:|---:|---|---|');
    for (const family of reachableFamilies) {
      lines.push(
        `| ${family.dataset} | ${family.lines} | ${family.reachable} | ` +
          `\`${family.oracle}\` | \`${family.parsed}\` |`,
      );
    }
    lines.push('');
  }
  const markdown = lines.join('\n');

  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, markdown, 'utf8');
  process.stdout.write(`${markdown}\nwrote ${jsonPath} and ${mdPath}\n`);
}

await main();
