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
import { dirname, join } from 'node:path';

import { VARPARSER_PER_CORPUS_2K } from './varparser-ledger.js';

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
    readonly metrics: { readonly fta: number; readonly ga?: number; readonly pa?: number };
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

/**
 * Where two charts first disagree, as a 1-based line number, or `null` if equal.
 *
 * The document ships a copy of the chart beside the page, and a copy is a claim
 * that it is the same picture: `docs/assets/accuracy-cost.svg` was fourteen
 * percentage points stale when this check was written (67.5% on the image, 81.4%
 * in the run). Comparing the bytes is the only way a copy cannot lie.
 */
export function firstDifferingLine(expected: string, actual: string): number | null {
  if (expected === actual) return null;
  const left = expected.split('\n');
  const right = actual.split('\n');
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return index + 1;
  }
  return null;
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

/** One corpus row on the shared 14-corpus denominator, with all three metrics. */
export interface SharedDenominatorRow {
  readonly dataset: string;
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/**
 * The accuracy-cost chart paragraph: `this engine sits at 0 tokens / 99.2% FTA,
 * SCOPE at ~12,040 tokens/1k / 76.8% FTA`.
 *
 * The chart beside this sentence is checked byte-for-byte against the run; the
 * number written in the sentence was not, and it drifted four points behind the
 * chart it describes in the same paragraph. Read it back like every other claim.
 */
export function accuracyCostChartClaims(
  markdown: string,
  where: string,
  engine: ScoredSystem,
): Claim[] {
  const match = /this engine sits at 0 tokens \/ ([\d.]+)% FTA/.exec(markdown);
  if (match === null) return [];
  return [
    {
      where: `${where}: accuracy-cost chart engine FTA`,
      claim: ratio(group(match, 1)),
      measured: engine.macro.fta,
      places: 1,
    },
  ];
}

/**
 * The shared 14-corpus sentence: `On the shared 14-corpus denominator the engine reads
 * **GA 96.98% / PA 90.41% / FTA 82.94%**`.
 *
 * The 16-corpus macro and the literature's 14-corpus macro are different denominators;
 * a reader that only checked the 16-corpus headline would let the like-for-like claim
 * drift. The measured side is the mean over exactly the fourteen VarParser corpora.
 */
export function sharedDenominatorClaims(
  markdown: string,
  where: string,
  rows: readonly SharedDenominatorRow[],
): Claim[] {
  const match =
    /On the shared 14-corpus denominator the engine reads \*\*GA ([\d.]+)% \/ PA ([\d.]+)% \/ FTA ([\d.]+)%\*\*/.exec(
      markdown,
    );
  if (match === null) return [];
  const names = new Set(VARPARSER_PER_CORPUS_2K.map((row) => row.dataset));
  const shared = rows.filter((row) => names.has(row.dataset));
  if (shared.length !== names.size) {
    throw new Error(`expected ${names.size} shared corpora, got ${shared.length}`);
  }
  const mean = (metric: 'ga' | 'pa' | 'fta'): number =>
    shared.reduce((sum, row) => sum + row[metric], 0) / shared.length;
  return [
    {
      where: `${where}: 14-corpus GA`,
      claim: ratio(group(match, 1)),
      measured: mean('ga'),
      places: 2,
    },
    {
      where: `${where}: 14-corpus PA`,
      claim: ratio(group(match, 2)),
      measured: mean('pa'),
      places: 2,
    },
    {
      where: `${where}: 14-corpus FTA`,
      claim: ratio(group(match, 3)),
      measured: mean('fta'),
      places: 2,
    },
  ];
}

/**
 * The official-recompute paragraph: `the macro averages are identical: 16-corpus
 * **GA 96.36% / PA 89.90% / FTA 81.29%** and shared 14-corpus **GA 98.00% / PA
 * 99.70% / FTA 97.30%**`.
 *
 * The paragraph reports what an independent implementation scored, and that
 * implementation agrees with this one to floating-point noise. Checking the
 * sentence against the engine's own macro therefore catches the drift that made
 * it stale: a run that moves the metrics and forgets this paragraph.
 */
export function officialRecomputeClaims(
  markdown: string,
  where: string,
  engine: ScoredSystem,
  rows: readonly SharedDenominatorRow[],
): Claim[] {
  const match =
    /the macro averages are identical: 16-corpus \*\*GA ([\d.]+)% \/ PA ([\d.]+)% \/ FTA ([\d.]+)%\*\* and shared\s+14-corpus \*\*GA ([\d.]+)% \/ PA ([\d.]+)% \/ FTA ([\d.]+)%\*\*/.exec(
      markdown,
    );
  if (match === null) return [];
  const names = new Set(VARPARSER_PER_CORPUS_2K.map((row) => row.dataset));
  const shared = rows.filter((row) => names.has(row.dataset));
  if (shared.length !== names.size) {
    throw new Error(`expected ${names.size} shared corpora, got ${shared.length}`);
  }
  const mean = (metric: 'ga' | 'pa' | 'fta'): number =>
    shared.reduce((sum, row) => sum + row[metric], 0) / shared.length;
  const sixteen: Array<['ga' | 'pa' | 'fta', number]> = [
    ['ga', engine.macro.ga],
    ['pa', engine.macro.pa],
    ['fta', engine.macro.fta],
  ];
  const claims: Claim[] = [];
  sixteen.forEach(([metric, measured], index) => {
    claims.push({
      where: `${where}: official recompute 16-corpus ${metric.toUpperCase()}`,
      claim: ratio(group(match, index + 1)),
      measured,
      places: 2,
    });
  });
  sixteen.forEach(([metric], index) => {
    claims.push({
      where: `${where}: official recompute 14-corpus ${metric.toUpperCase()}`,
      claim: ratio(group(match, index + 4)),
      measured: mean(metric),
      places: 2,
    });
  });
  return claims;
}

/** The interval the paired-bootstrap artefact writes for one metric. */
export interface PairedBootstrapInterval {
  readonly observed: number;
  readonly ciLow: number;
  readonly ciHigh: number;
  readonly pValue: number;
}

/** Subset of `benchmark/results/paired-bootstrap.json` needed by the gate. */
export interface PairedBootstrapReport {
  readonly varparser: {
    readonly fta: PairedBootstrapInterval;
    readonly pa: PairedBootstrapInterval;
  };
  readonly scope: {
    readonly fta: PairedBootstrapInterval;
    readonly pa: PairedBootstrapInterval;
  };
}

const signedPp = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;

/** Collapse whitespace around pipe-separated cells so padded and compact tables compare equal. */
function normalizeTableRow(line: string): string {
  return line
    .trim()
    .split('|')
    .map((cell) => cell.trim())
    .join('|');
}

/**
 * Check the statistical evidence table against the bootstrap artefact.
 *
 * The table is written by hand from `pnpm paired-bootstrap`; a stale interval
 * bound or p-value is exactly the kind of drift the rest of this file exists to
 * catch, so each row is reconstructed from the artefact and compared verbatim.
 * A missing row is a mismatch rather than a skip: a table that lost one of its
 * four rows must not look checked.
 */
export function pairedBootstrapMismatches(
  markdown: string,
  where: string,
  report: PairedBootstrapReport,
): Mismatch[] {
  const mismatches: Mismatch[] = [];
  const rows: Array<[string, number, string, PairedBootstrapInterval]> = [
    ['VarParser', 14, 'FTA', report.varparser.fta],
    ['VarParser', 14, 'PA', report.varparser.pa],
    ['SCOPE', 16, 'FTA', report.scope.fta],
    ['SCOPE', 16, 'PA', report.scope.pa],
  ];
  for (const [name, corpora, metric, interval] of rows) {
    const expected =
      `| ${name} | ${corpora} | ${metric} | ${signedPp(interval.observed)} | ` +
      `[${signedPp(interval.ciLow)}, ${signedPp(interval.ciHigh)}] | ` +
      `${interval.pValue.toFixed(4)} |`;
    const prefix = `| ${name} | ${corpora} | ${metric} |`;
    const line = markdown
      .split('\n')
      .find((candidate) => normalizeTableRow(candidate).startsWith(normalizeTableRow(prefix)));
    if (line === undefined) {
      mismatches.push({
        where: `${where}: ${name} ${metric}`,
        claim: expected,
        measured: 'row missing',
      });
    } else if (normalizeTableRow(line) !== normalizeTableRow(expected)) {
      // A `Mismatch` stores the document's wording in `claim` and the artefact's
      // value in `measured`; the reporter prints them in that order, so a swapped
      // pair turns every real drift into a message that blames the wrong side.
      mismatches.push({ where: `${where}: ${name} ${metric}`, claim: line, measured: expected });
    }
  }
  return mismatches;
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

/** One corpus's row in a `full-scale-*.json` artefact. */
export interface FullScaleVerdict {
  readonly dataset: string;
  readonly lines: number;
  readonly batches: number;
  readonly templates: number;
  readonly denied: number;
  readonly unmatched: number;
}

/**
 * A count the prose prints, resolved against the artefact.
 *
 * Separate from {@link Claim} because a count is compared exactly: `371` templates and
 * `372` are different claims, while two percentages are compared at the place the prose
 * prints. Reusing the percentage comparison would round `33` to `33.0%` and stop being
 * able to tell a template count from a rate.
 */
export interface CountClaim {
  readonly where: string;
  readonly claim: number;
  readonly measured: number;
}

/** Read one table cell as an integer: thousands separators and bold markers allowed. */
function count(cell: string | undefined): number | null {
  if (cell === undefined) return null;
  const digits = cell.replace(/[*_]/g, '').replace(/,/g, '').trim();
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * The full-scale table, read back out of the run that wrote it.
 *
 * Every column here is a count, so nothing is rounded: a corpus's template count is the
 * number of distinct templates its batches returned, and the table is generated by
 * `full-scale.ts` from the same JSON. The point of reading it back is that the table is
 * pasted into a document by hand, and a pasted table is exactly where a stale row lives.
 *
 * `Lines/s` and `Peak RSS` are deliberately *not* read: a rate describes the machine the
 * run borrowed, not the engine, and gating it would fail every rerun on a busier host.
 * They are printed so a reader can see the cost of the two passes.
 */
export function fullScaleClaims(
  markdown: string,
  verdicts: readonly FullScaleVerdict[],
): CountClaim[] {
  const claims: CountClaim[] = [];
  const columns = [
    ['lines', 0],
    ['batches', 1],
    ['templates', 2],
    ['denied', 3],
    ['unmatched', 4],
  ] as const;
  let found = 0;
  for (const verdict of verdicts) {
    const name = verdict.dataset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Whitespace around the name is allowed: a prettier-aligned table pads every cell,
    // and a gate that only reads `| Name |` cannot see a single row of it.
    const row = new RegExp(`^\\|\\s*${name}\\s*\\|(.+)\\|\\s*$`, 'm').exec(markdown);
    if (row === null) continue;
    found++;
    const cells = group(row, 1)
      .split('|')
      .map((cell) => count(cell));
    for (const [column, offset] of columns) {
      const written = cells[offset];
      if (written === null || written === undefined) {
        throw new Error(`${verdict.dataset}: the ${column} cell is not a count — reader broken`);
      }
      claims.push({
        where: `docs/evaluation.md §full scale: ${verdict.dataset} ${column}`,
        claim: written,
        measured: verdict[column],
      });
    }
  }
  if (found !== verdicts.length) {
    throw new Error(
      `the table describes ${found} of ${verdicts.length} corpora — ` +
        'a missing row is a table that never grew, not a corpus that vanished',
    );
  }
  return claims;
}

/** The counts printed as one row, summed and compared the same way. */
export function fullScaleTotals(
  markdown: string,
  verdicts: readonly FullScaleVerdict[],
): CountClaim[] {
  const row = /^\|\s*\*\*All\*\*\s*\|(.+)\|\s*$/m.exec(markdown);
  if (row === null) return [];
  const cells = group(row, 1)
    .split('|')
    .map((cell) => count(cell));
  const sum = (pick: (verdict: FullScaleVerdict) => number): number =>
    verdicts.reduce((total, verdict) => total + pick(verdict), 0);
  const totals = [
    ['lines', cells[0], sum((v) => v.lines)],
    ['denied', cells[3], sum((v) => v.denied)],
    ['unmatched', cells[4], sum((v) => v.unmatched)],
  ] as const;
  const claims: CountClaim[] = [];
  for (const [column, written, measured] of totals) {
    if (written === null || written === undefined) {
      throw new Error(`the total row's ${column} cell is not a count — reader broken`);
    }
    claims.push({
      where: `docs/evaluation.md §full scale: total ${column}`,
      claim: written,
      measured,
    });
  }
  return claims;
}

/** Compare counts exactly. A count has no precision to round to. */
export function compareCounts(claims: readonly CountClaim[]): Mismatch[] {
  return claims
    .filter((claim) => claim.claim !== claim.measured)
    .map((claim) => ({
      where: claim.where,
      claim: String(claim.claim),
      measured: String(claim.measured),
    }));
}

/**
 * Compare every claim to the artefact, at the precision the document prints.
 * * The comparison is made on the printed percentage, not on the ratio: rounding a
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

/**
 * The full-scale half of the gate.
 *
 * It lives in its own mode because the two halves need different inputs: the scored
 * figures come from one 2,000-line run that CI regenerates on every push, while the
 * full-scale table comes from 5.4 GB of raw corpora that only a machine holding them can
 * run. A gate that demanded both would never run, and a gate that skipped the second
 * silently would be a hole. So CI runs the first, and the second fails loudly if its
 * artefacts are missing rather than passing on evidence it does not have.
 */
export function fullScalePaths(argv: readonly string[]): string[] {
  const at = argv.indexOf('--json');
  // `indexOf` answers −1 when the flag is absent, and `argv[−1 + 1]` is `argv[0]` — which
  // is the mode flag itself. Reading a flag as a filename is the failure this guards.
  const selector = at < 0 ? undefined : argv[at + 1];
  return selector === undefined
    ? ['a', 'b', 'c'].map((group) => `benchmark/results/full-scale-${group}.json`)
    : selector.split(',');
}

async function verifyFullScale(argv: readonly string[]): Promise<void> {
  const paths = fullScalePaths(argv);

  const verdicts: FullScaleVerdict[] = [];
  for (const path of paths) {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as {
      verdicts: FullScaleVerdict[];
    };
    verdicts.push(...parsed.verdicts);
  }

  const evaluation = await readFile('docs/evaluation.md', 'utf8');
  const section = sectionOf(evaluation, '## Full scale');
  if (section.length === 0) throw new Error('docs/evaluation.md has no full-scale section');
  const claims = [...fullScaleClaims(section, verdicts), ...fullScaleTotals(section, verdicts)];
  if (claims.length === 0) {
    throw new Error('found no full-scale claims to check — the reader is broken, not the table');
  }

  console.log(`verified ${claims.length} full-scale counts against ${verdicts.length} corpora`);
  const mismatches = compareCounts(claims);
  for (const mismatch of mismatches) {
    console.error(
      `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
    );
  }
  if (mismatches.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log('every full-scale count matches the run');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--full-scale')) {
    await verifyFullScale(argv);
    return;
  }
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
  const sharedRows: SharedDenominatorRow[] = [];
  for (const row of engine.datasets) {
    if (row.metrics.ga === undefined || row.metrics.pa === undefined) continue;
    sharedRows.push({
      dataset: row.dataset,
      ga: row.metrics.ga,
      pa: row.metrics.pa,
      fta: row.metrics.fta,
    });
  }

  const claims: Claim[] = [
    ...headlineClaims(readme, readmePath, engine),
    ...tableRowClaims(readme, readmePath, engine),
    ...referenceRowClaims(evaluation, evaluationPath, engine),
    ...accuracyCostChartClaims(evaluation, evaluationPath, engine),
    ...sharedDenominatorClaims(evaluation, evaluationPath, sharedRows),
    ...officialRecomputeClaims(evaluation, evaluationPath, engine, sharedRows),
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
  await verifyPairedBootstrap(jsonPath, evaluationPath, evaluation);
  await verifyVarParserProtocol(jsonPath, evaluationPath, evaluation);
  await verifyChart(jsonPath, argv);
}

/** The five published rows of the evaluation-protocol parity table. */
export interface VarParserProtocolArtefact {
  readonly canonical14: Metrics;
  readonly canonical16: Metrics;
  readonly protocol14: Metrics;
  readonly protocol16: Metrics;
  readonly varparserPublished: Metrics;
}

const protocolPct = (value: number): string => `${(value * 100).toFixed(2)}%`;

/**
 * Reconstruct the protocol-parity table from its artefact.
 *
 * Two rows share the canonical label and two share the protocol label, so the
 * corpus count is part of what makes a row unique; a duplicated row would make a
 * line match the wrong expectation, which is why both label and count are
 * required in the prefix.
 */
export function varParserProtocolMismatches(
  markdown: string,
  where: string,
  report: VarParserProtocolArtefact,
): Mismatch[] {
  const lines = markdown.split('\n');
  const rows: Array<[string, number, Metrics]> = [
    ['Canonical TA-Eval-Rep (exact template strings)', 14, report.canonical14],
    ['Canonical TA-Eval-Rep (exact template strings)', 16, report.canonical16],
    [
      'VarParser-protocol canonicalisation (`process_template`, both columns)',
      14,
      report.protocol14,
    ],
    [
      'VarParser-protocol canonicalisation (`process_template`, both columns)',
      16,
      report.protocol16,
    ],
    ['VarParser Table 1 (published, 14 corpora)', 14, report.varparserPublished],
  ];
  const mismatches: Mismatch[] = [];
  for (const [name, corpora, metrics] of rows) {
    const expected =
      `| ${name} | ${corpora} | ${protocolPct(metrics.ga)} | ${protocolPct(metrics.pa)} | ` +
      `${protocolPct(metrics.fta)} |`;
    const prefix = `| ${name} | ${corpora} |`;
    const line = lines.find((candidate) =>
      normalizeTableRow(candidate).startsWith(normalizeTableRow(prefix)),
    );
    if (line === undefined) {
      mismatches.push({
        where: `${where}: protocol ${name} (${corpora})`,
        claim: expected,
        measured: 'row missing',
      });
    } else if (normalizeTableRow(line) !== normalizeTableRow(expected)) {
      mismatches.push({
        where: `${where}: protocol ${name} (${corpora})`,
        claim: expected,
        measured: line,
      });
    }
  }
  return mismatches;
}

/** Compare the evaluation-protocol parity table with the artefact beside the run. */
async function verifyVarParserProtocol(
  jsonPath: string,
  evaluationPath: string,
  evaluation: string,
): Promise<void> {
  const protocolPath = join(dirname(jsonPath), 'varparser-protocol.json');
  let report: VarParserProtocolArtefact;
  try {
    report = JSON.parse(await readFile(protocolPath, 'utf8')) as VarParserProtocolArtefact;
  } catch {
    console.log(`protocol parity table not compared (${protocolPath} is missing)`);
    return;
  }
  const mismatches = varParserProtocolMismatches(evaluation, evaluationPath, report);
  for (const mismatch of mismatches) {
    console.error(
      `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
    );
  }
  if (mismatches.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log('evaluation-protocol parity table in the evaluation doc matches the run');
}

/** Compare the paired-bootstrap interval table with the artefact beside the run. */
async function verifyPairedBootstrap(
  jsonPath: string,
  evaluationPath: string,
  evaluation: string,
): Promise<void> {
  const pairedPath = join(dirname(jsonPath), 'paired-bootstrap.json');
  let report: PairedBootstrapReport;
  try {
    report = JSON.parse(await readFile(pairedPath, 'utf8')) as PairedBootstrapReport;
  } catch {
    // Not a failure on its own: the numbers gate can run before the bootstrap
    // artefact exists. Printed so a silent skip is visible in the log.
    console.log(`paired bootstrap table not compared (${pairedPath} is missing)`);
    return;
  }
  const mismatches = pairedBootstrapMismatches(evaluation, evaluationPath, report);
  for (const mismatch of mismatches) {
    console.error(
      `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
    );
  }
  if (mismatches.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log('paired bootstrap intervals in the evaluation doc match the run');
}

/** The document's copy of the chart must be the chart this run drew. */
async function verifyChart(jsonPath: string, argv: readonly string[]): Promise<void> {
  const flag = argv.indexOf('--svg');
  const chartPath = (flag >= 0 ? argv[flag + 1] : undefined) ?? jsonPath.replace(/\.json$/, '.svg');
  const assetPath = 'docs/assets/accuracy-cost.svg';

  const [chart, asset] = await Promise.all([
    readFile(chartPath, 'utf8').catch(() => null),
    readFile(assetPath, 'utf8').catch(() => null),
  ]);
  if (chart === null || asset === null) {
    // Not a failure: an artefact can be verified without the chart beside it. But
    // it is printed, because a silent skip is how the stale copy survived.
    console.log(`chart not compared (${chart === null ? chartPath : assetPath} is missing)`);
    return;
  }

  const line = firstDifferingLine(asset, chart);
  if (line !== null) {
    console.error(
      `::error::${assetPath}: differs from the run at line ${line} — the document ships a chart the engine no longer draws`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`${assetPath} is the chart this run drew`);
}

if (process.argv[1]?.endsWith('verify-numbers.ts') === true) {
  await main();
}
