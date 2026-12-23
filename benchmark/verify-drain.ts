/**
 * Do the published official-Drain rerun numbers still describe the rerun?
 *
 * `pnpm verify:drain` re-runs the upstream Python Drain implementation at the
 * pinned loghub-2.0 commit and writes `benchmark/results/official-drain.json`.
 * The evaluation page publishes the resulting macro rows, and this checker reads
 * them back: a stale table or a missing row fails the job instead of shipping a
 * number the script no longer produces.
 *
 * Usage:
 *   npx tsx benchmark/verify-drain.ts \
 *     --json benchmark/results/official-drain.json \
 *     --evaluation docs/evaluation.md
 */

import { readFile } from 'node:fs/promises';

interface DrainMetrics {
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/** One cell where the official RQ2 table and the rerun disagree beyond rounding. */
export interface PublishedDiscrepancy {
  readonly dataset: string;
  readonly metric: string;
  readonly published: number;
  readonly rerun: number;
}

/** Comparison of the rerun with the official RQ2 effectiveness table. */
export interface PublishedRq2 {
  readonly comparedCells: number;
  readonly tolerance: number;
  readonly discrepancies: readonly PublishedDiscrepancy[];
}

/** The slice of `official-drain.json` this checker reads. */
export interface OfficialDrainReport {
  readonly official: { readonly commit: string };
  readonly macro16: DrainMetrics;
  readonly macro14: DrainMetrics;
  readonly publishedRq2?: PublishedRq2;
}

/** A figure the prose claims, and what the rerun says instead. */
export interface DrainMismatch {
  readonly where: string;
  readonly claim: string;
  readonly measured: string;
}

/** Format one macro row exactly as the evaluation document prints it. */
export function officialDrainRow(commit: string, corpora: 14 | 16, metrics: DrainMetrics): string {
  const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
  return (
    `| Official Python Drain (\`${commit.slice(0, 7)}\`) | ${corpora} | ` +
    `${pct(metrics.ga)} | ${pct(metrics.pa)} | ${pct(metrics.fta)} |`
  );
}

/**
 * The sentence the evaluation doc prints about the official RQ2 comparison.
 *
 * Built from the artefact rather than written twice, so a change in which cells
 * disagree cannot leave the prose quoting the old exceptions.
 */
export function publishedRq2Sentence(report: OfficialDrainReport): string | null {
  const published = report.publishedRq2;
  if (published === undefined) return null;
  const matched = published.comparedCells - published.discrepancies.length;
  if (published.discrepancies.length === 0) {
    return `on ${matched} of ${published.comparedCells} shared-corpus cells within ${published.tolerance}.`;
  }
  const exceptions = published.discrepancies
    .map(
      (item) =>
        `${item.dataset} ${item.metric.toUpperCase()} ${item.published.toFixed(3)} vs ${item.rerun.toFixed(3)}`,
    )
    .join(', ');
  return (
    `on ${matched} of ${published.comparedCells} shared-corpus cells within ${published.tolerance}; ` +
    `exceptions: ${exceptions}.`
  );
}

/** Split a pipe-separated table row into trimmed cells. */
function cellsOf(line: string): string[] {
  return line
    .trim()
    .split('|')
    .map((cell) => cell.trim());
}

/** Collapse padding around pipe-separated cells so aligned and compact table rows compare equal. */
function normalizeRow(line: string): string {
  return cellsOf(line).join('|');
}

/** Compare the two published rerun rows and the RQ2 comparison sentence with the artefact. */
export function officialDrainMismatches(
  markdown: string,
  where: string,
  report: OfficialDrainReport,
): DrainMismatch[] {
  const mismatches: DrainMismatch[] = [];
  const rows: Array<[14 | 16, DrainMetrics]> = [
    [14, report.macro14],
    [16, report.macro16],
  ];
  const lines = markdown.split('\n');
  for (const [corpora, metrics] of rows) {
    const expected = officialDrainRow(report.official.commit, corpora, metrics);
    const line = lines.find((candidate) => {
      const cells = cellsOf(candidate);
      return cells[1]?.startsWith('Official Python Drain (') === true && cells[2] === `${corpora}`;
    });
    const label = `${corpora}-corpus macro`;
    if (line === undefined) {
      mismatches.push({
        where: `${where}: official Drain ${label}`,
        claim: expected,
        measured: 'row missing',
      });
    } else if (normalizeRow(line) !== normalizeRow(expected)) {
      mismatches.push({
        where: `${where}: official Drain ${label}`,
        claim: line.trimEnd(),
        measured: expected,
      });
    }
  }
  const sentence = publishedRq2Sentence(report);
  if (sentence !== null) {
    const flat = markdown.replace(/\s+/g, ' ');
    if (!flat.includes(sentence)) {
      mismatches.push({
        where: `${where}: official Drain RQ2 comparison`,
        claim: sentence,
        measured: 'sentence missing or stale',
      });
    }
  }
  return mismatches;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((argument) => argument.startsWith(`${flag}=`));
    if (withEquals !== undefined) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const jsonPath = get('--json') ?? 'benchmark/results/official-drain.json';
  const evaluationPath = get('--evaluation') ?? 'docs/evaluation.md';

  const [reportText, evaluation] = await Promise.all([
    readFile(jsonPath, 'utf8'),
    readFile(evaluationPath, 'utf8'),
  ]);
  const report = JSON.parse(reportText) as OfficialDrainReport & {
    readonly corpora?: readonly unknown[];
  };
  if (report.corpora !== undefined && report.corpora.length !== 16) {
    throw new Error(
      `official Drain rerun covers ${report.corpora.length} corpora, not 16 — the table describes the 16-corpus run`,
    );
  }
  const mismatches = officialDrainMismatches(evaluation, evaluationPath, report);
  for (const mismatch of mismatches) {
    console.error(
      `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
    );
  }
  if (mismatches.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `official Drain macro rows in ${evaluationPath} match ${jsonPath} (commit ${report.official.commit.slice(0, 7)})`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
