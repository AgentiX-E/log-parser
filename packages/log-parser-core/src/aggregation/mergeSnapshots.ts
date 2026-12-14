/**
 * Snapshot combination.
 *
 * Two different questions need two different operations:
 *
 * - `mergeSnapshots` — the same window seen by several shards or sources. The
 *   window bounds must match, otherwise the result would claim to describe a
 *   period it does not.
 * - `rollupSnapshots` — many windows summarised over a period, keyed by event
 *   signature. This is what a "top event types over the last hour" view needs.
 */

import type { AggregatedBucket, AggregationSnapshot } from './types';

const SEP = '\u0000';

/** Combine snapshots of the same window (multi-source / multi-shard). */
export function mergeSnapshots(snapshots: readonly AggregationSnapshot[]): AggregationSnapshot {
  const [first, ...rest] = snapshots;
  if (!first) {
    throw new RangeError('mergeSnapshots requires at least one snapshot');
  }
  for (const other of rest) {
    if (other.windowStart !== first.windowStart || other.windowEnd !== first.windowEnd) {
      throw new RangeError(
        `mergeSnapshots requires identical windows, got [${first.windowStart}, ${first.windowEnd}) ` +
          `and [${other.windowStart}, ${other.windowEnd})`,
      );
    }
  }

  return assemble(
    first.windowStart,
    first.windowEnd,
    snapshots.flatMap((s) => s.buckets),
  );
}

/** Summarise several windows into one, keyed by event signature. */
export function rollupSnapshots(snapshots: readonly AggregationSnapshot[]): AggregationSnapshot {
  const [first, ...rest] = snapshots;
  if (!first) {
    throw new RangeError('rollupSnapshots requires at least one snapshot');
  }

  const windowStart = Math.min(first.windowStart, ...rest.map((s) => s.windowStart));
  const windowEnd = Math.max(first.windowEnd, ...rest.map((s) => s.windowEnd));
  return assemble(
    windowStart,
    windowEnd,
    snapshots.flatMap((s) => s.buckets),
  );
}

function assemble(
  windowStart: number,
  windowEnd: number,
  buckets: readonly AggregatedBucket[],
): AggregationSnapshot {
  const bySignature = new Map<string, AggregatedBucket>();

  for (const bucket of buckets) {
    const existing = bySignature.get(bucket.signature);
    bySignature.set(bucket.signature, existing ? combine(existing, bucket) : bucket);
  }

  // A key is `windowStart` plus the signature, so it must be recomputed from the
  // window being reported. Keeping the contributor's key named whichever window
  // happened to carry the most events, which made the same period produce a
  // different key depending on how its counts were split.
  const merged = [...bySignature.values()]
    .map((bucket) => ({ ...bucket, key: `${windowStart}${SEP}${bucket.signature}` }))
    .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature));
  const eventTypeCount = merged.filter((bucket) => !bucket.overflow).length;

  return {
    windowStart,
    windowEnd,
    buckets: merged,
    eventCount: merged.reduce((total, bucket) => total + bucket.count, 0),
    eventTypeCount,
  };
}

function combine(left: AggregatedBucket, right: AggregatedBucket): AggregatedBucket {
  const primary = left.count >= right.count ? left : right;
  const secondary = primary === left ? right : left;

  const combined: AggregatedBucket = {
    key: `${primary.key}`,
    signature: primary.signature,
    template: primary.template,
    groups: { ...primary.groups },
    count: left.count + right.count,
    firstSeen: Math.min(left.firstSeen, right.firstSeen),
    lastSeen: Math.max(left.lastSeen, right.lastSeen),
    severityHistogram: addHistograms(left.severityHistogram, right.severityHistogram),
    categoryHistogram: addHistograms(left.categoryHistogram, right.categoryHistogram),
    sources: [...new Set([...left.sources, ...right.sources])].sort(),
    // Keep the samples of the larger contributor: they are the most
    // representative of the merged mass, and concatenating would grow without
    // bound as more shards report in.
    samples: [...primary.samples],
  };

  if (primary.overflow || secondary.overflow) {
    return {
      ...combined,
      overflow: true,
      overflowedTypes: (left.overflowedTypes ?? 0) + (right.overflowedTypes ?? 0),
    };
  }
  return combined;
}

function addHistograms(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): Record<string, number> {
  const result: Record<string, number> = { ...left };
  for (const [key, value] of Object.entries(right)) {
    result[key] = (result[key] ?? 0) + value;
  }
  return result;
}

/** Key of an overflow bucket, exported so callers can detect it without string surgery. */
export const OVERFLOW_BUCKET_SIGNATURE = `${SEP}__overflow__`;
