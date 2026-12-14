import { describe, expect, it } from 'vitest';

import { mergeSnapshots, rollupSnapshots } from '../../src/aggregation/mergeSnapshots';
import type { AggregatedBucket, AggregationSnapshot } from '../../src/aggregation/types';

function bucket(
  signature: string,
  count: number,
  extra: Partial<AggregatedBucket> = {},
): AggregatedBucket {
  return {
    key: `0\u0000${signature}`,
    signature,
    template: signature,
    groups: {},
    count,
    firstSeen: 100,
    lastSeen: 200,
    severityHistogram: { error: count },
    categoryHistogram: { database: count },
    sources: ['api'],
    samples: [`${signature} sample`],
    ...extra,
  };
}

function snapshot(start: number, buckets: AggregatedBucket[]): AggregationSnapshot {
  return {
    windowStart: start,
    windowEnd: start + 1000,
    buckets,
    eventCount: buckets.reduce((total, item) => total + item.count, 0),
    eventTypeCount: buckets.filter((item) => !item.overflow).length,
  };
}

describe('mergeSnapshots', () => {
  it('sums counts of the same window across sources', () => {
    const merged = mergeSnapshots([snapshot(0, [bucket('A', 2)]), snapshot(0, [bucket('A', 3)])]);
    expect(merged.eventCount).toBe(5);
    expect(merged.buckets[0]).toMatchObject({
      signature: 'A',
      count: 5,
      firstSeen: 100,
      lastSeen: 200,
    });
    expect(merged.buckets[0]!.severityHistogram).toEqual({ error: 5 });
  });

  it('unions sources and keeps the larger contributor samples', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('A', 1, { sources: ['api'], samples: ['small'] })]),
      snapshot(0, [bucket('A', 9, { sources: ['web'], samples: ['big'] })]),
    ]);
    expect(merged.buckets[0]!.sources).toEqual(['api', 'web']);
    expect(merged.buckets[0]!.samples).toEqual(['big']);
  });

  it('keeps distinct signatures apart and re-sorts by count', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('B', 1), bucket('A', 2)]),
      snapshot(0, [bucket('B', 4)]),
    ]);
    expect(merged.buckets.map((item) => [item.signature, item.count])).toEqual([
      ['B', 5],
      ['A', 2],
    ]);
  });

  it('adds up overflow bookkeeping', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('\u0000__overflow__', 3, { overflow: true, overflowedTypes: 2 })]),
      snapshot(0, [bucket('\u0000__overflow__', 4, { overflow: true, overflowedTypes: 5 })]),
    ]);
    expect(merged.buckets[0]).toMatchObject({ count: 7, overflow: true, overflowedTypes: 7 });
    expect(merged.eventTypeCount).toBe(0);
  });

  it('tolerates an overflow bucket with unknown type bookkeeping', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('\u0000__overflow__', 3, { overflow: true })]),
      snapshot(0, [bucket('\u0000__overflow__', 4, { overflow: true, overflowedTypes: 5 })]),
    ]);
    expect(merged.buckets[0]).toMatchObject({ count: 7, overflow: true, overflowedTypes: 5 });
  });

  it('refuses to merge snapshots of different windows', () => {
    expect(() => mergeSnapshots([snapshot(0, []), snapshot(1000, [])])).toThrow(
      /identical windows/,
    );
  });

  it('refuses to merge nothing', () => {
    expect(() => mergeSnapshots([])).toThrow(RangeError);
  });

  it('is commutative on counts and associative', () => {
    const a = snapshot(0, [bucket('A', 1)]);
    const b = snapshot(0, [bucket('A', 2)]);
    const c = snapshot(0, [bucket('A', 4)]);

    expect(mergeSnapshots([a, b]).eventCount).toBe(mergeSnapshots([b, a]).eventCount);
    expect(mergeSnapshots([mergeSnapshots([a, b]), c]).eventCount).toBe(7);
    expect(mergeSnapshots([a, mergeSnapshots([b, c])]).eventCount).toBe(7);
  });
});

describe('rollupSnapshots', () => {
  it('sums one signature across windows and reports the covered period', () => {
    const rolled = rollupSnapshots([
      snapshot(0, [bucket('A', 2)]),
      snapshot(1000, [bucket('A', 3)]),
    ]);
    expect(rolled.windowStart).toBe(0);
    expect(rolled.windowEnd).toBe(2000);
    expect(rolled.eventCount).toBe(5);
    expect(rolled.buckets).toHaveLength(1);
    expect(rolled.buckets[0]!.count).toBe(5);
  });

  it('keeps separate signatures separate', () => {
    const rolled = rollupSnapshots([
      snapshot(0, [bucket('A', 2)]),
      snapshot(1000, [bucket('B', 3)]),
    ]);
    expect(rolled.buckets.map((item) => item.signature)).toEqual(['B', 'A']);
    expect(rolled.eventTypeCount).toBe(2);
  });

  it('refuses to roll up nothing', () => {
    expect(() => rollupSnapshots([])).toThrow(RangeError);
  });

  it('preserves the total event count of its inputs', () => {
    const inputs = [
      snapshot(0, [bucket('A', 2), bucket('B', 1)]),
      snapshot(1000, [bucket('A', 4)]),
    ];
    const expected = inputs.reduce((total, item) => total + item.eventCount, 0);
    expect(rollupSnapshots(inputs).eventCount).toBe(expected);
  });
});

describe('mergeSnapshots — edge shapes', () => {
  it('orders equal counts by signature', () => {
    const merged = mergeSnapshots([snapshot(0, [bucket('B', 1)]), snapshot(0, [bucket('A', 1)])]);
    expect(merged.buckets.map((item) => item.signature)).toEqual(['A', 'B']);
  });

  it('keeps the overflow count when only the right side tracks it', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('\u0000__overflow__', 1, { overflow: true })]),
      snapshot(0, [bucket('\u0000__overflow__', 2, { overflow: true, overflowedTypes: 4 })]),
    ]);
    expect(merged.buckets[0]!.overflowedTypes).toBe(4);
  });

  it('keeps the overflow count when only the left side tracks it', () => {
    // The mirror of the case above: whichever contributor carries the count is
    // the side that must survive, so both directions need an assertion.
    const merged = mergeSnapshots([
      snapshot(0, [bucket('\u0000__overflow__', 5, { overflow: true, overflowedTypes: 4 })]),
      snapshot(0, [bucket('\u0000__overflow__', 1, { overflow: true })]),
    ]);
    expect(merged.buckets[0]!.overflowedTypes).toBe(4);
  });

  it('adds the overflow count when both sides track it', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('\u0000__overflow__', 3, { overflow: true, overflowedTypes: 2 })]),
      snapshot(0, [bucket('\u0000__overflow__', 4, { overflow: true, overflowedTypes: 5 })]),
    ]);
    expect(merged.buckets[0]!.overflowedTypes).toBe(7);
  });

  it('merges disjoint histogram keys', () => {
    const merged = mergeSnapshots([
      snapshot(0, [bucket('A', 1, { severityHistogram: { error: 1 } })]),
      snapshot(0, [bucket('A', 2, { severityHistogram: { warning: 2 } })]),
    ]);
    expect(merged.buckets[0]!.severityHistogram).toEqual({ error: 1, warning: 2 });
  });
});

describe('rollupSnapshots — the key belongs to the window it reports', () => {
  /**
   * A bucket key is documented as `windowStart` plus the signature. Rollup used
   * to keep whichever contributor had the larger count, so the key named the
   * window that contributor came from while the snapshot named the whole period:
   * the same input, split differently, produced a different key for the same
   * bucket. A key that is not a function of the output is not a key.
   */
  const inWindow = (start: number, count: number): AggregationSnapshot =>
    snapshot(start, [bucket('shared <*>', count, { key: `${start}\u0000shared <*>` })]);

  it('names the rolled-up window, not the largest contributor', () => {
    const rolled = rollupSnapshots([inWindow(0, 1), inWindow(1000, 5)]);
    const [only] = rolled.buckets;
    expect(rolled.windowStart).toBe(0);
    expect(only!.key).toBe(`0\u0000shared <*>`);
  });

  it('gives the same period the same key whichever window dominates', () => {
    // Same two windows, opposite weight. The key describes the *rolled-up*
    // period, so it may not depend on which contributor happened to be larger.
    const early = rollupSnapshots([inWindow(0, 9), inWindow(1000, 1)]).buckets[0]!.key;
    const late = rollupSnapshots([inWindow(0, 1), inWindow(1000, 9)]).buckets[0]!.key;
    expect(early).toBe(late);
  });

  it('leaves mergeSnapshots keys unchanged, because its window never moves', () => {
    const merged = mergeSnapshots([snapshot(0, [bucket('A', 2)]), snapshot(0, [bucket('A', 3)])]);
    expect(merged.buckets[0]!.key).toBe(`0\u0000A`);
  });
});
