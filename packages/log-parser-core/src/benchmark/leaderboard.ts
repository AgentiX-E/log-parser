/**
 * Leaderboard construction and rendering.
 *
 * A leaderboard is only useful if it is *stable* (same inputs, same order) and
 * *ranked on a declared metric*. Both properties are implemented here rather
 * than in the CLI so that the rendered tables in the docs can be regenerated
 * byte-for-byte from the JSON artefact.
 */

import type { TemplateMetrics } from '../evaluation/templateMetrics.js';
import type { SystemResult } from './types.js';

/** A published reference point another system can be compared against. */
export interface SotaReference {
  /** Name of the reference system, e.g. `LILAC`. */
  readonly system: string;
  /** Where the numbers come from (paper, leaderboard URL, commit). */
  readonly source: string;
  /** Grouping accuracy, when the source reports it. */
  readonly ga?: number;
  /** Parsing accuracy, when the source reports it. */
  readonly pa?: number;
  /** Template F1, when the source reports it. */
  readonly fta?: number;
}

/** Signed distance between a candidate and a reference, per metric. */
export interface SotaGap {
  readonly system: string;
  readonly source: string;
  /** Candidate minus reference; positive means the candidate is ahead. */
  readonly ga: number | null;
  readonly pa: number | null;
  readonly fta: number | null;
}

/** Options for {@link renderLeaderboardMarkdown}. */
export interface LeaderboardOptions {
  readonly title?: string;
  /** Reference point rendered as a separate "gap to SOTA" block. */
  readonly sota?: SotaReference | null;
  /** System id used as the delta baseline (usually the pure-deterministic one). */
  readonly baselineId?: string | null;
  /** Free-form footnote appended after the tables. */
  readonly note?: string;
}

const METRIC_LABELS: ReadonlyArray<readonly [keyof TemplateMetrics, string]> = [
  ['ga', 'GA'],
  ['fga', 'FGA'],
  ['pa', 'PA'],
  ['pta', 'PTA'],
  ['rta', 'RTA'],
  ['fta', 'FTA'],
];

/** Percent with one decimal, or `n/a` for a non-finite value. */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return `${(value * 100).toFixed(1)}%`;
}

/** Signed percentage-point delta, e.g. `+6.3pp`. */
export function formatDelta(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  const scaled = value * 100;
  if (Math.abs(scaled) < 0.05) return '~';
  return `${scaled > 0 ? '+' : ''}${scaled.toFixed(1)}pp`;
}

/** USD with enough precision to distinguish sub-cent per-1k figures. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(5)}`;
  return `$${value.toFixed(4)}`;
}

/** Token counts with thousands separators. */
export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a';
  return Math.round(value).toLocaleString('en-US');
}

/**
 * Rank systems by template F1, then by cost, then by id.
 *
 * FTA is the primary key because GA alone can be 100% while the produced
 * template strings are half wrong; cost is the tie-break so that an equal score
 * prefers the cheaper system; id guarantees a deterministic order.
 */
export function rankSystems(results: readonly SystemResult[]): SystemResult[] {
  return [...results].sort((a, b) => {
    if (b.macro.fta !== a.macro.fta) return b.macro.fta - a.macro.fta;
    if (a.cost.usdPerThousandLines !== b.cost.usdPerThousandLines) {
      return a.cost.usdPerThousandLines - b.cost.usdPerThousandLines;
    }
    return a.system.localeCompare(b.system);
  });
}

/** Compare one system against a published reference point. */
export function gapToSota(result: SystemResult, sota: SotaReference): SotaGap {
  const diff = (ours: number, theirs: number | undefined): number | null =>
    theirs === undefined ? null : ours - theirs;

  return {
    system: sota.system,
    source: sota.source,
    ga: diff(result.macro.ga, sota.ga),
    pa: diff(result.macro.pa, sota.pa),
    fta: diff(result.macro.fta, sota.fta),
  };
}

/**
 * How much of the intended corpus set a system actually completed.
 *
 * A macro average over the datasets that succeeded is only comparable with
 * another macro average over the *same* datasets. When a system crashes on the
 * hard corpora it would otherwise look better than it is, so an incomplete run is
 * labelled instead of silently averaged.
 */
export function datasetCoverage(result: SystemResult): { covered: number; total: number } {
  return {
    covered: result.datasets.length,
    total: result.datasets.length + result.failures.length,
  };
}

function leaderboardRow(
  rank: number,
  result: SystemResult,
  baseline: SystemResult | undefined,
  withCoverage: boolean,
): string {
  const cells = [
    String(rank),
    result.label,
    result.family,
    result.model ?? '—',
    ...METRIC_LABELS.map(([key]) => formatPercent(result.macro[key])),
    baseline ? formatDelta(result.macro.fta - baseline.macro.fta) : '—',
    formatTokens(result.cost.tokensPerThousandLines),
    result.cost.priced ? formatUsd(result.cost.usdPerThousandLines) : 'n/a',
    `${(result.elapsedMs / 1000).toFixed(1)}s`,
  ];
  if (withCoverage) {
    const { covered, total } = datasetCoverage(result);
    cells.push(`${covered}/${total}`);
  }
  return `| ${cells.join(' | ')} |`;
}

/**
 * Render the main leaderboard table.
 *
 * @param results - Aggregated per-system results.
 * @param options - Title, baseline and SOTA reference.
 */
export function renderLeaderboardMarkdown(
  results: readonly SystemResult[],
  options: LeaderboardOptions = {},
): string {
  const ranked = rankSystems(results);
  const baseline =
    options.baselineId === null || options.baselineId === undefined
      ? undefined
      : ranked.find((entry) => entry.system === options.baselineId);

  const header = [
    '#',
    'System',
    'Family',
    'Model',
    ...METRIC_LABELS.map(([, label]) => label),
    'ΔFTA',
    'tok/1k',
    '$/1k',
    'Time',
  ];
  // Coverage only appears when it is not complete: an unconditional column would
  // be noise on every run that worked, and the runs that worked are the norm.
  const incomplete = ranked.filter((entry) => entry.failures.length > 0);
  if (incomplete.length > 0) header.push('Coverage');

  const lines: string[] = [];

  lines.push(`## ${options.title ?? 'Leaderboard (macro average)'}`);
  lines.push('');
  lines.push(`| ${header.join(' | ')} |`);
  lines.push(`|${header.map(() => '---').join('|')}|`);
  ranked.forEach((entry, index) =>
    lines.push(leaderboardRow(index + 1, entry, baseline, incomplete.length > 0)),
  );

  if (incomplete.length > 0) {
    lines.push('');
    lines.push(
      '> **Incomplete runs.** A macro average is taken over completed datasets only, so it is',
    );
    lines.push('> not comparable across systems that did not complete the same set:');
    for (const entry of ranked) {
      if (entry.failures.length === 0) continue;
      const detail = entry.failures
        .map((failure) => `${failure.dataset} (${failure.reason})`)
        .join(', ');
      const { covered, total } = datasetCoverage(entry);
      lines.push(`> - ${entry.label}: ${covered}/${total} — ${detail}`);
    }
  }

  if (options.sota) {
    lines.push('');
    lines.push(`### Gap to SOTA — ${options.sota.system}`);
    lines.push('');
    lines.push(`Reference: ${options.sota.source}`);
    lines.push('');
    lines.push('| System | GA | PA | FTA | Verdict |');
    lines.push('|---|---|---|---|---|');
    for (const entry of ranked) {
      const gap = gapToSota(entry, options.sota);
      const verdict = gap.fta === null ? 'unavailable' : gap.fta >= 0 ? 'ahead' : 'behind';
      lines.push(
        `| ${entry.label} | ${formatDelta(gap.ga)} | ${formatDelta(gap.pa)} | ${formatDelta(gap.fta)} | ${verdict} |`,
      );
    }
  }

  if (options.note) {
    lines.push('');
    lines.push(options.note);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Render the per-dataset FTA matrix, one row per dataset.
 *
 * Macro averages hide long-tail systems: a system can win the average and lose
 * half the datasets. The matrix makes that visible.
 */
export function renderDatasetMatrixMarkdown(
  results: readonly SystemResult[],
  metric: keyof TemplateMetrics = 'fta',
): string {
  const ranked = rankSystems(results);
  if (ranked.length === 0) return '';

  const datasetNames: string[] = [];
  const seen = new Set<string>();
  for (const entry of ranked) {
    for (const dataset of entry.datasets) {
      if (seen.has(dataset.dataset)) continue;
      seen.add(dataset.dataset);
      datasetNames.push(dataset.dataset);
    }
  }
  datasetNames.sort((a, b) => a.localeCompare(b));

  const lines: string[] = [];
  lines.push(`### Per-dataset ${metric.toUpperCase()}`);
  lines.push('');
  lines.push(`| Dataset | ${ranked.map((entry) => entry.label).join(' | ')} |`);
  lines.push(`|---|${ranked.map(() => '---').join('|')}|`);

  for (const name of datasetNames) {
    const cells = ranked.map((entry) => {
      const dataset = entry.datasets.find((candidate) => candidate.dataset === name);
      return dataset ? formatPercent(dataset.metrics[metric]) : '—';
    });
    lines.push(`| ${name} | ${cells.join(' | ')} |`);
  }

  lines.push(
    `| **Macro** | ${ranked.map((entry) => formatPercent(entry.macro[metric])).join(' | ')} |`,
  );
  lines.push('');
  return lines.join('\n');
}
