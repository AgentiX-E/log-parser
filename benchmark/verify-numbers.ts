/**
 * Do the published numbers still describe the run that produced them?
 *
 * Every figure in `README.md` and `docs/evaluation.md` is a claim about one
 * artefact, and a claim written by hand is a claim that can quietly stop being
 * true. It has happened here: the reference-points table kept `87.2% / 78.8%`
 * for two rounds after the engine read `89.9% / 81.3%`, and two per-corpus
 * sentences kept the FTA of a corpus before the mechanism that fixed it. Nobody
 * lied; the numbers were correct when they were typed.
 *
 * So the numbers are read back from the artefact and compared to the prose, and
 * a mismatch fails the job. This is not a second definition of correctness — the
 * artefact is the only definition — it is a spelling check with consequences.
 *
 * What is deliberately *not* checked: historical deltas (`PA 88.19 → 88.56`) and
 * per-mechanism ablations. Those describe runs that are not this one, and a gate
 * that demanded they track the current engine would force history to be rewritten
 * every time the engine improves.
 *
 * Usage:
 *   npx tsx benchmark/verify-numbers.ts --json benchmark/results/deterministic.json
 */

import { readFile } from 'node:fs/promises';

/** The six numbers one system is scored on, as ratios in `[0, 1]`. */
interface Metrics {
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/** One corpus's row in the artefact. */
interface CorpusRow {
  readonly dataset: string;
  readonly metrics: Metrics & { readonly [key: string]: number };
}

/** One system's row in the artefact. */
interface SystemRow {
  readonly system: string;
  readonly label: string;
  readonly macro: Metrics & { readonly [key: string]: number };
  readonly datasets: readonly CorpusRow[];
}

/**
 * What every reader in this file actually needs from a system row.
 *
 * The readers are given this rather than the artefact's full row so a test can
 * build one from three numbers, and so a change to the artefact's shape cannot
 * silently move a number this file checks.
 */
export interface ScoredSystem {
  readonly macro: Metrics;
  readonly datasets: readonly {
    readonly dataset: string;
    readonly metrics: { readonly fta: number };
  }[];
}

/** The artefact `loghub-benchmark.ts` writes. */
interface Artefact {
  readonly provenance: { readonly commit: string; readonly generatedAt: string };
  readonly systems: readonly (SystemRow & ScoredSystem)[];
}

/** A figure the prose claims, and what the artefact says instead. */
export interface Mismatch {
  readonly where: string;
  readonly claim: string;
  readonly measured: string;
}

/** A figure the prose claims, resolved against the artefact. */
export interface Claim {
  /** Human-readable location, e.g. `README.md: headline`. */
  readonly where: string;
  /** The number as written. */
  readonly claim: number;
  /** The number the artefact holds, in the same unit as `claim`. */
  readonly measured: number;
  /** One decimal place is what both documents print. */
  readonly places: number;
}

/** Read one capture group, or fail loudly: a reader that matches but cannot read is broken. */
function group(match: RegExpExecArray, index: number): string {
  const value = match[index];
  if (value === undefined)
    throw new Error(`regex group ${index} is missing — the reader is broken`);
  return value;
}

/** Format a ratio as the percentage the documents print. */
function pct(value: number, places = 1): string {
  return `${(value * 100).toFixed(places)}%`;
}

/** Round-trip a written percentage back to a ratio. */
function ratio(text: string): number {
  return Number(text) / 100;
}

/**
 * The headline sentence every round writes first.
 *
 * `macro GA 96.4% / PA 89.9% / FTA 81.3%` — three numbers, one sentence, and the
 * one place a reader looks before anything else.
 */
export function headlineClaims(markdown: string, where: string, engine: ScoredSystem): Claim[] {
  const match = /macro GA ([\d.]+)% \/ PA ([\d.]+)% \/ FTA ([\d.]+)%/.exec(markdown);
  if (match === null) return [];
  return [
    {
      where: `${where}: headline GA`,
      claim: ratio(group(match, 1)),
      measured: engine.macro.ga,
      places: 1,
    },
    {
      where: `${where}: headline PA`,
      claim: ratio(group(match, 2)),
      measured: engine.macro.pa,
      places: 1,
    },
    {
      where: `${where}: headline FTA`,
      claim: ratio(group(match, 3)),
      measured: engine.macro.fta,
      places: 1,
    },
  ];
}

/**
 * The benchmark table's engine row: `| **log-parser** (label) | **96.4%** | **89.9%** | **81.3%** |`.
 *
 * The label is allowed to differ from the artefact's: the table names the product,
 * the artefact names the configuration.
 */
export function tableRowClaims(markdown: string, where: string, engine: ScoredSystem): Claim[] {
  const match =
    /^\| \*\*log-parser\*\* \(.+?\) \| \*\*([\d.]+)%\*\* \| \*\*([\d.]+)%\*\* \| \*\*([\d.]+)%\*\*/m.exec(
      markdown,
    );
  if (match === null) return [];
  return [
    {
      where: `${where}: table GA`,
      claim: ratio(group(match, 1)),
      measured: engine.macro.ga,
      places: 1,
    },
    {
      where: `${where}: table PA`,
      claim: ratio(group(match, 2)),
      measured: engine.macro.pa,
      places: 1,
    },
    {
      where: `${where}: table FTA`,
      claim: ratio(group(match, 3)),
      measured: engine.macro.fta,
      places: 1,
    },
  ];
}

/**
 * The reference-points row that puts the engine beside the literature.
 *
 * `| **log-parser (deterministic)** | — | 16 corpora | 96.4% | 89.9% | 81.3% | ... |`
 */
export function referenceRowClaims(markdown: string, where: string, engine: ScoredSystem): Claim[] {
  const match =
    /^\| \*\*log-parser \(deterministic\)\*\* \| [^|]+ \| ([^|]+) \| \*{0,2}([\d.]+)%\*{0,2} \| \*{0,2}([\d.]+)%\*{0,2} \| \*{0,2}([\d.]+)%\*{0,2} \|/m.exec(
      markdown,
    );
  if (match === null) return [];
  return [
    {
      where: `${where}: reference GA`,
      claim: ratio(group(match, 2)),
      measured: engine.macro.ga,
      places: 1,
    },
    {
      where: `${where}: reference PA`,
      claim: ratio(group(match, 3)),
      measured: engine.macro.pa,
      places: 1,
    },
    {
      where: `${where}: reference FTA`,
      claim: ratio(group(match, 4)),
      measured: engine.macro.fta,
      places: 1,
    },
  ];
}

/**
 * Per-corpus pairs of the form `HDFS 0.0% → 93.3%`, read from one section only.
 *
 * The left number belongs to the baseline system and the right to the engine, so
 * both sides are checked: a stale baseline is as wrong as a stale result, and it
 * is the easier of the two to miss.
 */
export function perCorpusClaims(
  section: string,
  where: string,
  engine: ScoredSystem,
  baseline: ScoredSystem | undefined,
): Claim[] {
  const claims: Claim[] = [];
  // Prose wraps: `OpenStack` can end a line with its figure on the next one, so the
  // section is flattened before it is scanned. A checker that only reads unwrapped
  // sentences stops checking the moment a paragraph is edited.
  const flat = section.replace(/\s+/g, ' ');
  const pattern = /([A-Za-z][\w]*)(?:, [A-Za-z][\w]*)* ([\d.]+)% → ([\d.]+)%/g;
  for (const match of flat.matchAll(pattern)) {
    const dataset = group(match, 1);
    const ours = engine.datasets.find((row) => row.dataset === dataset);
    const theirs = baseline?.datasets.find((row) => row.dataset === dataset);
    if (ours === undefined) continue;
    claims.push({
      where: `${where}: ${dataset} baseline FTA`,
      claim: ratio(group(match, 2)),
      measured: theirs?.metrics.fta ?? Number.NaN,
      places: 1,
    });
    claims.push({
      where: `${where}: ${dataset} FTA`,
      claim: ratio(group(match, 3)),
      measured: ours.metrics.fta,
      places: 1,
    });
  }
  return claims;
}

/**
 * The macro improvement over the baseline, written as `+38.4pp of macro FTA`.
 *
 * This is a difference of two ratios rather than one, which is why it has its own
 * reader: `81.3 − 42.9` is a number the prose cannot get right by rounding twice.
 */
export function deltaClaim(
  markdown: string,
  where: string,
  engine: ScoredSystem,
  baseline?: ScoredSystem,
): Claim[] {
  if (baseline === undefined) return [];
  // Anchored on the sentence rather than on the phrase: "pp of macro FTA" also
  // appears beside a mechanism's own ablation a few lines later, and the first
  // match must not depend on which paragraph happens to come first.
  const match = /equal cost, by \*\*\+([\d.]+)pp of macro FTA\*\*/.exec(markdown);
  if (match === null) return [];
  return [
    {
      where: `${where}: macro FTA delta over baseline`,
      claim: Number(group(match, 1)) / 100,
      measured: engine.macro.fta - baseline.macro.fta,
      places: 1,
    },
  ];
}

/**
 * Compare every claim to the artefact, at the precision the document prints.
 *
 * The comparison is made on the printed percentage, not on the ratio: rounding a
 * ratio to one place would call `89.9%` and `90.4%` equal, which is exactly the
 * drift this gate exists to catch.
 */
export function compareClaims(claims: readonly Claim[]): Mismatch[] {
  return claims
    .filter(
      (claim) =>
        Number.isFinite(claim.measured) &&
        pct(claim.measured, claim.places) !== pct(claim.claim, claim.places),
    )
    .map((claim) => ({
      where: claim.where,
      claim: pct(claim.claim, claim.places),
      measured: pct(claim.measured, claim.places),
    }));
}

/** Cut one `##`/`###` section out of a document, so a check cannot read a neighbour's prose. */
export function sectionOf(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  if (start < 0) return '';
  const rest = markdown.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Read the artefact and hand back the two systems the documents talk about. */
function pickSystems(artefact: Artefact): { engine: ScoredSystem; baseline?: ScoredSystem } {
  const engine = artefact.systems.find((row) => row.system === 'engine');
  if (engine === undefined) {
    throw new Error(
      `artefact has no \`engine\` row (has: ${artefact.systems.map((s) => s.system).join(', ')})`,
    );
  }
  return { engine, baseline: artefact.systems.find((row) => row.system === 'drain-ts-default') };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const jsonPath = argv[argv.indexOf('--json') + 1] ?? 'benchmark/results/deterministic.json';
  const readmePath = 'README.md';
  const evaluationPath = 'docs/evaluation.md';

  const artefact = JSON.parse(await readFile(jsonPath, 'utf8')) as Artefact;
  const { engine, baseline } = pickSystems(artefact);

  const corpora = new Set(engine.datasets.map((row) => row.dataset));
  if (corpora.size !== 16) {
    throw new Error(
      `artefact covers ${corpora.size} corpora, not 16 — the documents describe the 16-corpus run`,
    );
  }

  const readme = await readFile(readmePath, 'utf8');
  const evaluation = await readFile(evaluationPath, 'utf8');

  const benchmarkSection = sectionOf(readme, '### Deterministic, zero tokens');

  const claims: Claim[] = [
    ...headlineClaims(readme, readmePath, engine),
    ...tableRowClaims(readme, readmePath, engine),
    ...referenceRowClaims(evaluation, evaluationPath, engine),
    ...perCorpusClaims(benchmarkSection, `${readmePath} §deterministic`, engine, baseline),
    ...deltaClaim(benchmarkSection, `${readmePath} §deterministic`, engine, baseline),
  ];

  if (claims.length === 0) {
    throw new Error('found no published claims to check — the reader is broken, not the documents');
  }

  const mismatches = compareClaims(claims);
  const bySite = new Map<string, number>();
  for (const claim of claims) bySite.set(claim.where, (bySite.get(claim.where) ?? 0) + 1);

  console.log(
    `verified ${claims.length} published figures against ${jsonPath} (commit ${artefact.provenance.commit.slice(0, 7)})`,
  );
  for (const [site, count] of bySite) console.log(`  ${count}  ${site}`);

  if (mismatches.length > 0) {
    for (const mismatch of mismatches) {
      console.error(
        `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  console.log('all published figures match the run');
}

if (process.argv[1]?.endsWith('verify-numbers.ts') === true) {
  await main();
}
