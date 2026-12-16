/**
 * Rare-group stratification of the TA-Eval-Rep metrics.
 *
 * The macro numbers this project publishes are line-weighted over all 16 corpora, so
 * they are dominated by the few templates that own almost every line. Loghub-2.0 is
 * long-tailed: TRAIL/TAILOR (arXiv 2609.25261) reports that groups with fewer than five
 * instances are a large share of *templates* while being a rounding error in *lines*.
 * A parser can therefore read well in the macro and still be wrong on every rare event.
 *
 * This module does not invent a new metric. It applies the TAILOR cut to the oracle
 * groups, partitions the aligned (truth, parsed) line sequences, and runs the exact
 * same {@link computeTemplateMetrics} on each partition. The overall block is equal to
 * calling that function on the full input, so stratification is additive and auditable:
 * `rare.totalLines + frequent.totalLines === overall.totalLines`.
 *
 * It is deliberately read-only. It observes where the parser is weak; it never changes
 * a template or a score. The augmentation that acts on the weak part lives elsewhere.
 */
import { computeTemplateMetrics, type TemplateMetrics } from './templateMetrics.js';

/**
 * TAILOR's rare-group cut: an oracle template seen fewer than five times.
 * The value is the threshold itself, not the maximum rare size (a group of exactly
 * five instances is frequent).
 */
export const RARE_GROUP_THRESHOLD = 5;

/** True when a group of `size` oracle instances is rare. */
export function isRareGroup(size: number, threshold = RARE_GROUP_THRESHOLD): boolean {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`group size must be a positive integer, got ${size}`);
  }
  return size < threshold;
}

/** Line-index partitions by the size of each line's oracle template. */
export interface RarityPartition {
  readonly rare: readonly number[];
  readonly frequent: readonly number[];
}

/**
 * Partition line indices by how often their oracle template occurs.
 *
 * The group size is counted from `groundTruth`, never from `parsed`: rarity is a
 * property of the dataset's ground truth, not of whatever the parser happened to
 * produce. A line whose oracle group has `size < threshold` is rare.
 */
export function partitionByRarity(
  groundTruth: readonly string[],
  threshold = RARE_GROUP_THRESHOLD,
): RarityPartition {
  const counts = new Map<string, number>();
  for (const template of groundTruth) {
    counts.set(template, (counts.get(template) ?? 0) + 1);
  }

  const rare: number[] = [];
  const frequent: number[] = [];
  for (let i = 0; i < groundTruth.length; i += 1) {
    const size = counts.get(groundTruth[i]!)!;
    (size < threshold ? rare : frequent).push(i);
  }
  return { rare, frequent };
}

function subset(values: readonly string[], indices: readonly number[]): string[] {
  return indices.map((i) => values[i]!);
}

/** Metrics split by oracle-group rarity, with the unsplit result for reference. */
export interface StratifiedMetrics {
  readonly rare: TemplateMetrics;
  readonly frequent: TemplateMetrics;
  readonly overall: TemplateMetrics;
  /** Oracle groups whose size is below the threshold. */
  readonly rareGroups: number;
  /** Oracle groups whose size is at or above the threshold. */
  readonly frequentGroups: number;
  /** Threshold used for the split. */
  readonly threshold: number;
}

/**
 * Compute the full metric suite on rare lines, frequent lines, and all lines.
 *
 * @throws when the two input sequences are not aligned one-to-one (delegated to
 *   {@link computeTemplateMetrics}).
 */
export function computeStratifiedMetrics(
  groundTruth: readonly string[],
  parsed: readonly string[],
  threshold = RARE_GROUP_THRESHOLD,
): StratifiedMetrics {
  // Align first so a length mismatch fails before any partition work.
  const overall = computeTemplateMetrics(groundTruth, parsed);
  const { rare, frequent } = partitionByRarity(groundTruth, threshold);

  const counts = new Map<string, number>();
  for (const template of groundTruth) {
    counts.set(template, (counts.get(template) ?? 0) + 1);
  }
  let rareGroups = 0;
  let frequentGroups = 0;
  for (const size of counts.values()) {
    if (size < threshold) rareGroups += 1;
    else frequentGroups += 1;
  }

  return {
    rare: computeTemplateMetrics(subset(groundTruth, rare), subset(parsed, rare)),
    frequent: computeTemplateMetrics(subset(groundTruth, frequent), subset(parsed, frequent)),
    overall,
    rareGroups,
    frequentGroups,
    threshold,
  };
}
