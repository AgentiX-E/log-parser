/**
 * Four readings that look like mechanisms, measured instead of argued.
 *
 * Each would fix a real, sizeable family of wrong lines, and each is contradicted by a
 * larger family inside the same 32,000 lines. Measuring them here keeps the record from
 * rotting: if a future change makes one viable, these numbers move and the rule can be
 * reconsidered on evidence rather than memory.
 *
 * - **The closer belongs to the value.** Hadoop writes `headroom=<memory:0, vCores:-27>`
 *   and its annotation ends `vCores:<*>`: the last wildcard absorbs the `>`. A handful of
 *   families are wrong for exactly one character. But thousands of annotated lines keep a
 *   closer that has no opener inside its own token, and the engine already reproduces
 *   almost all of them.
 * - **A glued remnant is part of the value.** Mac writes `com.apple.Addres(<*>)` where its
 *   annotation writes `<*>(<*>)`, so the remnant looks like part of the value. Most
 *   corpora keep the remnant instead.
 * - **A name with a digit index is text.** HPC's annotation keeps `ee0` and `alt0`; BGL's
 *   masks `U11`, and HPC masks `storage234` on its own lines.
 * - **The qualifier before `::` is a value.** Mac masks a third of its qualified names;
 *   BGL masks none of its 35.
 *
 * Zero tokens, zero network.
 *
 * Usage:
 *   npx tsx benchmark/annotation-claims.ts --datasets all \
 *     --md benchmark/results/annotation-claims.md \
 *     --json benchmark/results/annotation-claims.json
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

/** A closer as written, and the opener that would pair with it. */
const PAIRED: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };

/** A token shaped like a device index: letters, then digits. */
const DEVICE_NAME = /^[A-Za-z]+\d+$/;

/** A token that carries a placeholder and letters in the same word. */
const GLUED = /(?:[A-Za-z0-9_.-]+<[A-Za-z_*]+>)|(?:<[A-Za-z_*]+>[A-Za-z0-9_.-]+)/;

/** What one claim would win, and what the corpora say instead. */
interface Tally {
  /** Positions where the annotation reads it the way the claim does, and the engine does not. */
  wins: number;
  /** Positions where the annotation reads it the other way and the engine already agrees. */
  breaks: number;
  /** Positions that are evidence for neither reading. */
  other: number;
}

/** One claim, per corpus and in total. */
interface Claim extends Tally {
  readonly id: string;
  readonly title: string;
  readonly byCorpus: readonly ({ dataset: string } & Tally)[];
}

function flag(argv: readonly string[], name: string, fallback: string): string {
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals !== undefined) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
}

function tokens(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/** The index of a closer that has no opener inside its own token, or `-1`. */
function unpairedCloser(template: string): number {
  for (const match of template.matchAll(/<[A-Za-z_*]+>([)\]}>])/g)) {
    const at = match.index ?? 0;
    const start = template.lastIndexOf(' ', at) + 1;
    const end = template.indexOf(' ', at + match[0].length);
    const token = template.slice(start, end < 0 ? template.length : end);
    const closer = match[1]!;
    const opened = token.split(PAIRED[closer]!).length - 1;
    const closed = token.split(closer).length - 1;
    if (closed > opened) return at + match[0].length - 1;
  }
  return -1;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const selector = flag(argv, '--datasets', 'all');
  const systemId = flag(argv, '--systems', 'engine');
  const mdPath = flag(argv, '--md', 'benchmark/results/annotation-claims.md');
  const jsonPath = flag(argv, '--json', mdPath.replace(/\.md$/, '.json'));
  const cacheDir = flag(argv, '--cache-dir', '.cache/loghub');

  const [system] = buildSystems([systemId]);
  if (system === undefined) throw new Error(`unknown system: ${systemId}`);
  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });

  const maps = {
    closer: new Map<string, Tally>(),
    glued: new Map<string, Tally>(),
    device: new Map<string, Tally>(),
    qualifier: new Map<string, Tally>(),
  };
  const bump = (map: Map<string, Tally>, dataset: string, field: keyof Tally): void => {
    const entry = map.get(dataset) ?? { wins: 0, breaks: 0, other: 0 };
    entry[field] += 1;
    map.set(dataset, entry);
  };

  for (const corpus of corpora) {
    const parsed = await system.run(corpus);
    for (let index = 0; index < corpus.lines.length; index += 1) {
      const oracle = corpus.oracle[index]!;
      const produces = parsed.templates[index]!;
      const line = corpus.lines[index]!;
      const correct = produces === oracle;

      // `the closer belongs to the value`: the edit asked for is dropping the unpaired
      // closer from the template the engine produced.
      const at = unpairedCloser(produces);
      if (at >= 0) {
        const without = produces.slice(0, at) + produces.slice(at + 1);
        if (without === oracle) bump(maps.closer, corpus.name, 'wins');
      }
      if (unpairedCloser(oracle) >= 0) {
        bump(maps.closer, corpus.name, correct ? 'breaks' : 'other');
      }

      const raw = tokens(line);
      const expected = tokens(oracle);
      const produced = tokens(produces);
      if (raw.length !== expected.length || raw.length !== produced.length) continue;

      for (let position = 0; position < raw.length; position += 1) {
        const token = raw[position]!;
        const want = expected[position]!;
        const got = produced[position]!;

        // `the remnant is part of the value`: the engine keeps a glued token, so the claim
        // only fires where it kept one and the annotation did not.
        if (GLUED.test(got) || GLUED.test(want)) {
          if (want === got) bump(maps.glued, corpus.name, 'breaks');
          else if (want === '<*>' && GLUED.test(got)) bump(maps.glued, corpus.name, 'wins');
          else bump(maps.glued, corpus.name, 'other');
        }

        // `a name with a digit index is text`: the engine masks it and the annotation keeps
        // it. The counterexample is the annotation masking it as well.
        if (DEVICE_NAME.test(token)) {
          if (want === token && got !== token) bump(maps.device, corpus.name, 'wins');
          else if (want === '<*>' && got === '<*>') bump(maps.device, corpus.name, 'breaks');
          else bump(maps.device, corpus.name, 'other');
        }

        // `the qualifier before :: is a value`: the engine keeps it and the annotation
        // masks it. The counterexample is the annotation keeping the qualifier too.
        if (token.includes('::')) {
          if (want !== '<*>' && want.includes('::') && got === want) {
            bump(maps.qualifier, corpus.name, 'breaks');
          } else if (got.includes('::') && want.startsWith('<*>')) {
            bump(maps.qualifier, corpus.name, 'wins');
          } else {
            bump(maps.qualifier, corpus.name, 'other');
          }
        }
      }
    }
  }

  const build = (id: string, title: string, map: Map<string, Tally>): Claim => {
    const byCorpus = [...map.entries()]
      .map(([dataset, entry]) => ({ dataset, ...entry }))
      .sort((left, right) => right.wins - left.wins || right.breaks - left.breaks);
    return {
      id,
      title,
      byCorpus,
      wins: byCorpus.reduce((sum, entry) => sum + entry.wins, 0),
      breaks: byCorpus.reduce((sum, entry) => sum + entry.breaks, 0),
      other: byCorpus.reduce((sum, entry) => sum + entry.other, 0),
    };
  };

  const claims: Claim[] = [
    build(
      'closer',
      'A closer with no opener in its token belongs to the value it follows',
      maps.closer,
    ),
    build('glued', 'A placeholder glued to letters is one value with them', maps.glued),
    build('device', 'A name with a digit index (`ee0`, `alt0`) is text, not a value', maps.device),
    build('qualifier', 'The qualifier before `::` is a value', maps.qualifier),
  ];

  const lines: string[] = [];
  lines.push('# Claims the corpora refuse', '');
  lines.push(
    `System \`${system.id}\`. Each row is a reading that would fix a real family and is`,
    'contradicted by a larger one. **Wins** is where the annotation reads the position the',
    'way the claim does and the engine does not; **breaks** is where the annotation reads',
    'it the other way and the engine already agrees there — the lines the change would take',
    'away; **other** is evidence for neither.',
    '',
  );
  lines.push('| Claim | Wins | Breaks | Other | Cost |', '|---|---:|---:|---:|---:|');
  for (const claim of claims) {
    const cost = claim.wins === 0 ? '—' : `${(claim.breaks / claim.wins).toFixed(1)}×`;
    lines.push(`| ${claim.title} | ${claim.wins} | ${claim.breaks} | ${claim.other} | ${cost} |`);
  }
  lines.push('');
  for (const claim of claims) {
    lines.push(`## ${claim.title}`, '');
    lines.push('| Dataset | Wins | Breaks | Other |', '|---|---:|---:|---:|');
    for (const entry of claim.byCorpus.filter((item) => item.wins + item.breaks + item.other > 0)) {
      lines.push(`| ${entry.dataset} | ${entry.wins} | ${entry.breaks} | ${entry.other} |`);
    }
    lines.push('');
  }
  const markdown = lines.join('\n');

  const report = { system: system.id, claims };
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, markdown, 'utf8');
  process.stdout.write(`${markdown}\nwrote ${jsonPath} and ${mdPath}\n`);
}

await main();
