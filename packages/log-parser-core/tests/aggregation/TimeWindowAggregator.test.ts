import { describe, expect, it } from 'vitest';

import { TimeWindowAggregator, buildSignature } from '../../src/aggregation/TimeWindowAggregator';
import type { AggregationEvent } from '../../src/aggregation/types';

const BASE = 1_700_000_000_000; // divisible by 1_000, so windows start on BASE

function event(
  timestamp: number,
  template: string,
  extra: Partial<AggregationEvent> = {},
): AggregationEvent {
  return { line: `${template} line`, timestamp, template, ...extra };
}

describe('TimeWindowAggregator — bucketing', () => {
  it('aligns windows to the epoch and collapses one template into one bucket', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.addAll([event(BASE + 10, 'A'), event(BASE + 20, 'A'), event(BASE + 1500, 'A')]);

    const [first, second] = aggregator.flush();
    expect(first).toBeDefined();
    expect(first!.windowStart).toBe(BASE);
    expect(first!.windowEnd).toBe(BASE + 1000);
    expect(first!.buckets).toHaveLength(1);
    expect(first!.buckets[0]!.count).toBe(2);
    expect(second!.windowStart).toBe(BASE + 1000);
    expect(second!.buckets[0]!.count).toBe(1);
  });

  it('keeps the event count equal to the sum of bucket counts', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    for (let i = 0; i < 10; i += 1) {
      aggregator.add(event(BASE + i, i % 3 === 0 ? 'A' : 'B'));
    }
    const [snapshot] = aggregator.flush();
    const sum = snapshot!.buckets.reduce((total, bucket) => total + bucket.count, 0);
    expect(sum).toBe(10);
    expect(snapshot!.eventCount).toBe(10);
    expect(snapshot!.eventTypeCount).toBe(2);
  });

  it('records first and last sighting, severity, category, sources and samples', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, maxSamplesPerBucket: 2 });
    aggregator.add(
      event(BASE + 500, 'A', { severity: 'error', category: 'database', source: 'api' }),
    );
    aggregator.add(
      event(BASE + 100, 'A', { severity: 'warning', category: 'database', source: 'web' }),
    );
    aggregator.add(
      event(BASE + 900, 'A', { severity: 'error', category: 'network', source: 'api' }),
    );
    aggregator.add(event(BASE + 950, 'A', { severity: 'error' }));

    const [bucket] = aggregator.flush()[0]!.buckets;
    expect(bucket!.firstSeen).toBe(BASE + 100);
    expect(bucket!.lastSeen).toBe(BASE + 950);
    expect(bucket!.severityHistogram).toEqual({ error: 3, warning: 1 });
    expect(bucket!.categoryHistogram).toEqual({ database: 2, network: 1, unknown: 1 });
    expect(bucket!.sources).toEqual(['api', 'web']);
    expect(bucket!.samples).toHaveLength(2);
    expect(bucket!.samples[0]).toContain('A line');
  });

  it('splits a template by group-by dimensions', () => {
    const aggregator = new TimeWindowAggregator({
      windowMs: 1000,
      groupBy: ['service'],
      maxEventTypesPerWindow: 10,
    });
    aggregator.add(event(BASE + 1, 'A', { attributes: { service: 'api' } }));
    aggregator.add(event(BASE + 2, 'A', { attributes: { service: 'api' } }));
    aggregator.add(event(BASE + 3, 'A', { attributes: { service: 'web' } }));
    aggregator.add(event(BASE + 4, 'A'));

    const snapshot = aggregator.flush()[0]!;
    expect(snapshot.buckets.map((bucket) => bucket.groups)).toEqual([
      { service: 'api' },
      {},
      { service: 'web' },
    ]);
    expect(snapshot.buckets.map((bucket) => bucket.count)).toEqual([2, 1, 1]);
    expect(new Set(snapshot.buckets.map((bucket) => bucket.signature)).size).toBe(3);
  });

  it('orders buckets by descending count, then by signature', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 1, 'B'));
    aggregator.add(event(BASE + 2, 'A'));
    aggregator.add(event(BASE + 3, 'C'));
    aggregator.add(event(BASE + 4, 'C'));

    expect(aggregator.flush()[0]!.buckets.map((bucket) => bucket.template)).toEqual([
      'C',
      'A',
      'B',
    ]);
  });

  it('gives every bucket a window-scoped key and a window-independent signature', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 1, 'A'));
    aggregator.add(event(BASE + 1001, 'A'));

    const [first, second] = aggregator.flush();
    expect(first!.buckets[0]!.signature).toBe(second!.buckets[0]!.signature);
    expect(first!.buckets[0]!.key).not.toBe(second!.buckets[0]!.key);
  });
});

describe('TimeWindowAggregator — watermark', () => {
  it('closes only windows that are complete at the watermark', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 10, 'A'));
    aggregator.add(event(BASE + 1500, 'B'));

    expect(aggregator.advance(BASE + 999)).toEqual([]);
    const closed = aggregator.advance(BASE + 2000);
    expect(closed.map((snapshot) => snapshot.windowStart)).toEqual([BASE, BASE + 1000]);
  });

  it('honours allowed lateness before closing', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, allowedLatenessMs: 500 });
    aggregator.add(event(BASE + 10, 'A'));

    expect(aggregator.advance(BASE + 1000)).toEqual([]);
    expect(aggregator.advance(BASE + 1499)).toEqual([]);
    expect(aggregator.advance(BASE + 1500)).toHaveLength(1);
  });

  it('accepts a late event inside the lateness budget and drops it afterwards', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, allowedLatenessMs: 500 });
    aggregator.add(event(BASE + 10, 'A'));
    aggregator.add(event(BASE + 400, 'A')); // still inside the open window
    expect(aggregator.flush()[0]!.eventCount).toBe(2);

    const fresh = new TimeWindowAggregator({ windowMs: 1000 });
    fresh.add(event(BASE + 10, 'A'));
    fresh.advance(BASE + 5000);
    fresh.add(event(BASE + 20, 'A'));

    expect(fresh.stats).toEqual({
      accepted: 1,
      lateDropped: 1,
      overflowMerged: 0,
      windowsClosed: 1,
    });
    expect(fresh.flush()).toEqual([]);
  });

  it('flushes everything and refuses to emit twice', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 10, 'A'));
    aggregator.add(event(BASE + 1010, 'A'));

    expect(aggregator.flush()).toHaveLength(2);
    expect(aggregator.flush()).toEqual([]);
    expect(aggregator.advance(BASE + 1e9)).toEqual([]);
    expect(aggregator.stats.windowsClosed).toBe(2);
  });

  it('peeks across several open windows in time order', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 1500, 'B'));
    aggregator.add(event(BASE + 10, 'A'));

    expect(aggregator.peek().map((snapshot) => snapshot.windowStart)).toEqual([BASE, BASE + 1000]);
    expect(aggregator.stats.windowsClosed).toBe(0);
  });

  it('treats a configured dimension that the event does not carry as empty', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, groupBy: ['service', 'host'] });
    aggregator.add(event(BASE + 1, 'A', { attributes: { host: 'h1', other: 'ignored' } }));

    const [bucket] = aggregator.flush()[0]!.buckets;
    expect(bucket!.groups).toEqual({ host: 'h1' });
  });

  it('peeks without closing', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    aggregator.add(event(BASE + 10, 'A'));

    expect(aggregator.peek()).toHaveLength(1);
    expect(aggregator.peekAt(BASE + 999)?.eventCount).toBe(1);
    expect(aggregator.peekAt(BASE + 5000)).toBeUndefined();
    expect(aggregator.flush()).toHaveLength(1);
  });
});

describe('TimeWindowAggregator — guards', () => {
  it('absorbs excess event types into an overflow bucket without losing counts', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, maxEventTypesPerWindow: 2 });
    for (const template of ['A', 'A', 'B', 'B', 'C', 'D']) {
      aggregator.add(event(BASE + 1, template));
    }

    const snapshot = aggregator.flush()[0]!;
    expect(snapshot.eventCount).toBe(6);
    expect(snapshot.eventTypeCount).toBe(2);

    const overflow = snapshot.buckets.find((bucket) => bucket.overflow);
    expect(overflow).toBeDefined();
    expect(overflow!.count).toBe(2);
    expect(overflow!.overflowedTypes).toBe(2);
    expect(overflow!.template).toBe('<overflow>');
    expect(snapshot.buckets.reduce((total, bucket) => total + bucket.count, 0)).toBe(6);
    expect(aggregator.stats.overflowMerged).toBe(2);
  });

  it('keeps sampling independent of the overflow guard', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000, maxSamplesPerBucket: 0 });
    aggregator.add(event(BASE + 1, 'A'));
    const [bucket] = aggregator.flush()[0]!.buckets;
    expect(bucket!.samples).toEqual([]);
    expect(bucket!.count).toBe(1);
  });

  it.each([
    [{ windowMs: 0 }],
    [{ windowMs: Number.NaN }],
    [{ windowMs: 1000, allowedLatenessMs: -1 }],
    [{ windowMs: 1000, maxEventTypesPerWindow: 0 }],
    [{ windowMs: 1000, maxSamplesPerBucket: -1 }],
  ])('rejects an invalid configuration %j', (config) => {
    expect(() => new TimeWindowAggregator(config as never)).toThrow(RangeError);
  });

  it('rejects a non-finite timestamp instead of guessing', () => {
    const aggregator = new TimeWindowAggregator({ windowMs: 1000 });
    expect(() => aggregator.add(event(Number.NaN, 'A'))).toThrow(RangeError);
    expect(() => aggregator.advance(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('buildSignature', () => {
  it('is the template itself without dimensions', () => {
    expect(buildSignature('A', [], {})).toBe('A');
  });

  it('follows the configured dimension order, not the attribute order', () => {
    const left = buildSignature('A', ['svc', 'host'], { host: 'h1', svc: 's1' });
    const right = buildSignature('A', ['svc', 'host'], { svc: 's1', host: 'h1' });
    expect(left).toBe(right);
    expect(left).not.toBe(buildSignature('A', ['host', 'svc'], { svc: 's1', host: 'h1' }));
  });

  it('cannot be forged by a template that contains the separator characters', () => {
    expect(buildSignature('A|x', [], {})).not.toBe(buildSignature('A', ['x'], { x: '' }));
  });
});
