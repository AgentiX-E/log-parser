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

/** A `null` written where a value belongs: `ws=null,`, `contentView=null`. */
const KEYED_NULL = /(?:^|[=:])null[.,;:)\]}]?$/;

/**
 * A decimal written after `=`: `getTopPadding=333.0,`, `Translation=-24.0`.
 *
 * The anchor is a lookbehind for `=` and nothing else. Anchoring on `:` as well swept in every
 * timestamp (`09:21:58.929`), and allowing the start of a token swept in Spark's bare quantities
 * (`5.2`); together they turned 20 counterexamples into 1,781.
 */
const KEYED_DECIMAL = /(?<==)-?\d+\.\d+(?![.\w])[.,;)\]}]?$/;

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
  /**
   * What the ablation said, when the reading was implemented and reverted.
   *
   * A position count cannot close a claim on its own, in either direction: two of these
   * readings *win* at the position level and lose at the template level, because a token
   * that is wrong for its cluster costs a whole template rather than a line. Recording
   * the ablation here is what keeps the verdict honest — otherwise this table would
   * announce a "reopen" for a reading that has already been priced and refused.
   */
  readonly ablation?: string;
}

/**
 * Whether the corpora still refuse the claim, or have changed their mind.
 *
 * A refusal is a measurement, and a measurement can expire. This is the only part of the
 * file that has an opinion, and all it says is which side of the ratio the annotation is
 * on today — the claim is not implemented either way, because a position count is not a
 * licence to write a rule (`docs/evaluation.md`). What it does buy is a signal: if a
 * future corpus set flips one of these, the refusal is stale and the reading must be
 * re-priced with an ablation rather than argued from this table.
 */
function verdict(claim: Claim): 'refused' | 'reversed' | 'reopen' | 'undecided' {
  if (claim.ablation !== undefined) return 'reversed';
  if (claim.wins === 0 && claim.breaks === 0) return 'undecided';
  return claim.wins > claim.breaks ? 'reopen' : 'refused';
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
  // The `>` half of this reading is implemented (`masking/CloserAbsorption.ts`), so it is a
  // mechanism now, not a claim: measuring it here would report 0 wins and read like a
  // refusal. What is still refused is `)` and `]`, which the same corpora keep as text.
  for (const match of template.matchAll(/<[A-Za-z_*]+>([)\]}])/g)) {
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
  // `--strict` fails on a claim whose ratio has flipped: the refusal recorded in the docs
  // would then be stale, and a stale refusal is worse than no refusal because it reads
  // like a measurement. The workflow runs with it so the record cannot rot silently.
  const strict = argv.includes('--strict');

  const [system] = buildSystems([systemId]);
  if (system === undefined) throw new Error(`unknown system: ${systemId}`);
  const corpora = await loadCorpora(selectSpecs(selector), { cacheDir });

  const maps = {
    closer: new Map<string, Tally>(),
    glued: new Map<string, Tally>(),
    device: new Map<string, Tally>(),
    qualifier: new Map<string, Tally>(),
    nullValue: new Map<string, Tally>(),
    keyedDecimal: new Map<string, Tally>(),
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

        // `a keyed null is a value`: the annotation masks it and the engine keeps it. The
        // counterexample is the annotation keeping `contentView=null` while masking `ws=null`.
        if (KEYED_NULL.test(token)) {
          const masked = got.replace(/null/, '<*>');
          if (masked !== got && want === masked) bump(maps.nullValue, corpus.name, 'wins');
          else if (want === got) bump(maps.nullValue, corpus.name, 'breaks');
          else bump(maps.nullValue, corpus.name, 'other');
        }

        // `a keyed decimal is two values`: the annotation splits `333.0`, the engine keeps it
        // whole. The counterexample is HealthApp, which keeps `old=6983.0` whole.
        if (KEYED_DECIMAL.test(token)) {
          const splitToken = got.replace(/=-?<[A-Za-z_*]+>/, '=<*>.<*>');
          if (splitToken !== got && want === splitToken)
            bump(maps.keyedDecimal, corpus.name, 'wins');
          else if (want === got) bump(maps.keyedDecimal, corpus.name, 'breaks');
          else bump(maps.keyedDecimal, corpus.name, 'other');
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

  const build = (id: string, title: string, map: Map<string, Tally>, ablation?: string): Claim => {
    const byCorpus = [...map.entries()]
      .map(([dataset, entry]) => ({ dataset, ...entry }))
      .sort((left, right) => right.wins - left.wins || right.breaks - left.breaks);
    return {
      id,
      title,
      byCorpus,
      ablation,
      wins: byCorpus.reduce((sum, entry) => sum + entry.wins, 0),
      breaks: byCorpus.reduce((sum, entry) => sum + entry.breaks, 0),
      other: byCorpus.reduce((sum, entry) => sum + entry.other, 0),
    };
  };

  const claims: Claim[] = [
    build(
      'closer',
      'A `)` or `]` with no opener in its token belongs to the value it follows',
      maps.closer,
    ),
    build('glued', 'A placeholder glued to letters is one value with them', maps.glued),
    build('device', 'A name with a digit index (`ee0`, `alt0`) is text, not a value', maps.device),
    build('qualifier', 'The qualifier before `::` is a value', maps.qualifier),
    build(
      'null',
      'A `null` written after a key is a value',
      maps.nullValue,
      'implemented and reverted: Android template F1 −0.58pp, macro FTA −0.037pp',
    ),
    build(
      'keyed-decimal',
      'A keyed decimal is two values (`x=333.0`)',
      maps.keyedDecimal,
      'implemented and reverted: macro +0.014pp by splitting the corpora against themselves (Android 199/199 as two values, HealthApp 17/17 as one)',
    ),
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
    'A favourable ratio here is **not** a licence to write the rule. The last two rows favour',
    'the claim and lose at template level: masking a keyed `null` costs Android 0.58pp of',
    'template F1, because a token that is wrong for its cluster costs a whole template rather',
    'than a line, and a keyed decimal splits the corpora against themselves (Android reads it as',
    'two values, HealthApp as one) for +0.014pp of macro F1. Both were implemented, ablated and',
    'reverted — `docs/evaluation.md` has the ablation numbers, and the ablation, not this table,',
    'is the arbiter.',
    '',
  );
  lines.push('| Claim | Wins | Breaks | Other | Cost | Verdict |', '|---|---:|---:|---:|---:|---|');
  for (const claim of claims) {
    const cost = claim.wins === 0 ? '—' : `${(claim.breaks / claim.wins).toFixed(1)}×`;
    const where = verdict(claim);
    const shown =
      where === 'reopen'
        ? '**reopen** — the corpora now favour it'
        : where === 'reversed'
          ? `reversed at template level — ${claim.ablation}`
          : where;
    lines.push(
      `| ${claim.title} | ${claim.wins} | ${claim.breaks} | ${claim.other} | ${cost} | ${shown} |`,
    );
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

  const reopened = claims.filter((claim) => verdict(claim) === 'reopen');
  const report = { system: system.id, claims, reopened: reopened.map((claim) => claim.id) };
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await mkdir(dirname(mdPath), { recursive: true });
  await writeFile(mdPath, markdown, 'utf8');
  process.stdout.write(`${markdown}\nwrote ${jsonPath} and ${mdPath}\n`);
  if (strict && reopened.length > 0) {
    process.stderr.write(
      `::error::${reopened.length} refused reading(s) flipped: ${reopened
        .map((claim) => `${claim.id} (${claim.wins} won / ${claim.breaks} lost)`)
        .join(', ')}. Re-price with an ablation before the refusal is restated.\n`,
    );
    process.exitCode = 1;
  }
}

await main();
