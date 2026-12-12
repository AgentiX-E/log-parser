/**
 * Ablation accounting.
 *
 * Every optimisation in this project has to pay rent: if switching a feature off
 * does not move the metric, the feature is dead weight and must be deleted.
 * These helpers turn a set of variant runs into that verdict table.
 */

import type { TemplateMetrics } from '../evaluation/templateMetrics.js';
import type { CostBreakdown } from './cost.js';
import type { SystemResult } from './types.js';

/** One configuration under test. */
export interface AblationVariant {
  readonly id: string;
  readonly label: string;
  /** Features that were switched off relative to the full system. */
  readonly disabled: readonly string[];
  readonly metrics: TemplateMetrics;
  readonly cost: CostBreakdown;
}

/** Contribution of one variant, measured against the full system. */
export interface AblationDelta {
  readonly id: string;
  readonly label: string;
  readonly disabled: readonly string[];
  /** Variant minus full system, per metric. Negative means the feature helps. */
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
  /** Variant minus full system in USD per 1,000 lines. */
  readonly usdPerThousandLines: number;
  readonly tokensPerThousandLines: number;
}

/** Options for {@link renderAblationMarkdown}. */
export interface AblationOptions {
  readonly title?: string;
  readonly note?: string;
}

/**
 * Build a variant from a completed system result.
 *
 * @param result - Aggregated system result.
 * @param disabled - Features the variant had switched off.
 */
export function ablationVariantFrom(
  result: SystemResult,
  disabled: readonly string[],
): AblationVariant {
  return {
    id: result.system,
    label: result.label,
    disabled,
    metrics: result.macro,
    cost: result.cost,
  };
}

/**
 * Compute signed contributions against a baseline (the full system).
 *
 * The full system itself is included with zero deltas so that a single table
 * shows both the absolute numbers and the contribution of each feature.
 */
export function computeAblationDeltas(
  baseline: AblationVariant,
  variants: readonly AblationVariant[],
): AblationDelta[] {
  const rows: AblationDelta[] = [
    {
      id: baseline.id,
      label: baseline.label,
      disabled: baseline.disabled,
      ga: 0,
      pa: 0,
      fta: 0,
      usdPerThousandLines: 0,
      tokensPerThousandLines: 0,
    },
  ];

  for (const variant of variants) {
    if (variant.id === baseline.id) continue;
    rows.push({
      id: variant.id,
      label: variant.label,
      disabled: variant.disabled,
      ga: variant.metrics.ga - baseline.metrics.ga,
      pa: variant.metrics.pa - baseline.metrics.pa,
      fta: variant.metrics.fta - baseline.metrics.fta,
      usdPerThousandLines: variant.cost.usdPerThousandLines - baseline.cost.usdPerThousandLines,
      tokensPerThousandLines:
        variant.cost.tokensPerThousandLines - baseline.cost.tokensPerThousandLines,
    });
  }

  return rows;
}

/**
 * Order variants by absolute FTA impact, largest first.
 *
 * The baseline (zero delta) always stays first so the reader sees the reference
 * row before the perturbations; ties fall back to id for determinism.
 */
export function sortByImpact(deltas: readonly AblationDelta[]): AblationDelta[] {
  const [head, ...tail] = deltas;
  const sorted = [...tail].sort((a, b) => {
    const byImpact = Math.abs(b.fta) - Math.abs(a.fta);
    return byImpact !== 0 ? byImpact : a.id.localeCompare(b.id);
  });
  return head ? [head, ...sorted] : sorted;
}

/**
 * Render the ablation table.
 *
 * @example
 * renderAblationMarkdown(sortByImpact(computeAblationDeltas(full, variants)))
 */
export function renderAblationMarkdown(
  deltas: readonly AblationDelta[],
  options: AblationOptions = {},
): string {
  const lines: string[] = [];
  lines.push(`## ${options.title ?? 'Ablation (contribution vs full system)'}`);
  lines.push('');
  lines.push('| Variant | Disabled | ΔGA | ΔPA | ΔFTA | Δtok/1k | Δ$/1k | Verdict |');
  lines.push('|---|---|---|---|---|---|---|---|');

  for (const row of deltas) {
    const disabled = row.disabled.length > 0 ? row.disabled.join(', ') : '—';
    const verdict = verdictFor(row);
    const cells = [
      row.label,
      disabled,
      signed(row.ga * 100, 'pp'),
      signed(row.pa * 100, 'pp'),
      signed(row.fta * 100, 'pp'),
      signed(row.tokensPerThousandLines, ''),
      signed(row.usdPerThousandLines, ''),
      verdict,
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }

  if (options.note) {
    lines.push('');
    lines.push(options.note);
  }
  lines.push('');
  return lines.join('\n');
}

function signed(value: number, unit: string): string {
  if (!Number.isFinite(value)) return 'n/a';
  if (Math.abs(value) < 0.05) return '~';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}${unit}`;
}

/**
 * One-word reading of a variant.
 *
 * `removable` is the only verdict that authorises deleting code: it means the
 * feature was switched off and the score did not drop.
 */
function verdictFor(row: AblationDelta): string {
  if (row.disabled.length === 0) return 'reference';
  const gain = -row.fta * 100;
  if (gain > 0.5) return `helps (+${gain.toFixed(1)}pp)`;
  if (gain < -0.5) return `hurts (${gain.toFixed(1)}pp)`;
  return 'removable';
}
