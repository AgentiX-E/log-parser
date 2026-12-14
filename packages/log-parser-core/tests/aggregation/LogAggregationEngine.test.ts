import { describe, expect, it } from 'vitest';

import { BaselineAnomalyDetector } from '../../src/aggregation/AnomalyDetector';
import { LogAggregationEngine } from '../../src/aggregation/LogAggregationEngine';

const BASE = 1_700_000_000_000;

function engine(options: Partial<ConstructorParameters<typeof LogAggregationEngine>[0]> = {}) {
  return new LogAggregationEngine({
    aggregation: { windowMs: 1000 },
    clock: () => BASE,
    ...options,
  });
}

describe('LogAggregationEngine', () => {
  it('classifies and aggregates a raw line in one step', () => {
    const instance = engine();
    instance.push({ line: 'ERROR: connection refused by 10.0.0.1' });

    const [snapshot] = instance.flush();
    expect(snapshot!.eventCount).toBe(1);
    expect(snapshot!.buckets[0]).toMatchObject({
      template: 'ERROR: connection refused by <*>',
      severityHistogram: { error: 1 },
      categoryHistogram: { network: 1 },
    });
  });

  it('prefers the parser template when one is supplied', () => {
    const instance = engine();
    instance.push({ line: 'ERROR job 42 failed', template: 'ERROR job <*> failed' });
    expect(instance.flush()[0]!.buckets[0]!.template).toBe('ERROR job <*> failed');
  });

  it('accepts a severity extracted by an adapter', () => {
    const instance = engine();
    instance.push({ line: 'job 42 failed', severity: 'WARN' });
    instance.push({ line: 'job 43 failed', severity: 'not-a-level' });

    const [snapshot] = instance.flush();
    expect(snapshot!.buckets[0]!.severityHistogram).toEqual({ warning: 1, unknown: 1 });
  });

  it('accepts caller-supplied categories, including custom ones', () => {
    const instance = engine();
    instance.push({ line: 'job 42 failed', category: 'billing' });
    expect(instance.flush()[0]!.buckets[0]!.categoryHistogram).toEqual({ billing: 1 });
  });

  it('supports custom category rules through options', () => {
    const instance = engine({
      categories: {
        includeBuiltins: false,
        rules: [{ category: 'billing', patterns: [/\bchargeback\b/i] }],
      },
    });
    instance.push({ line: 'chargeback accepted' });
    expect(instance.flush()[0]!.buckets[0]!.categoryHistogram).toEqual({ billing: 1 });
  });

  it('classifies without aggregating', () => {
    const instance = engine();
    expect(instance.classify('[SEVERE] kernel panic')).toEqual({
      severity: 'critical',
      category: 'system',
    });
  });

  it('groups by attributes and merges cross-source snapshots', () => {
    const instance = engine({ aggregation: { windowMs: 1000, groupBy: ['service'] } });
    instance.push({ line: 'started', attributes: { service: 'api' }, source: 'a' });
    instance.push({ line: 'started', attributes: { service: 'web' }, source: 'b' });

    const [snapshot] = instance.flush();
    expect(snapshot!.buckets).toHaveLength(2);
    expect(snapshot!.buckets.map((bucket) => bucket.groups.service)).toEqual(['api', 'web']);
  });

  it('accepts a batch', () => {
    const instance = engine();
    instance.push([{ line: 'started' }, { line: 'started' }, { line: 'stopped' }]);
    expect(instance.flush()[0]!.eventCount).toBe(3);
  });

  it('applies the anomaly hook to every emitted window', () => {
    const instance = engine({ anomalyDetector: new BaselineAnomalyDetector() });
    instance.push({ line: 'started' });
    expect(instance.flush()[0]!.anomalies).toEqual([]);
    expect(instance.peek()).toEqual([]);
  });

  it('defaults the watermark to the clock and the clock to the wall clock', () => {
    const fixed = engine({ clock: () => BASE + 5000 });
    fixed.push({ line: 'started', timestamp: BASE });
    // The default watermark is the clock, so the window that holds the event is
    // closed — together with the silent windows the clock has moved past.
    const closed = fixed.advance();
    expect(closed[0]!.windowStart).toBe(BASE);
    expect(closed[0]!.eventCount).toBe(1);

    const wallClock = new LogAggregationEngine({ aggregation: { windowMs: 1000 } });
    const now = Date.now();
    wallClock.push({ line: 'started' });
    const [snapshot] = wallClock.flush();
    expect(snapshot!.windowStart).toBeLessThanOrEqual(now);
    expect(snapshot!.windowEnd).toBeGreaterThan(now - 1000);
  });

  it('leaves anomalies undefined without a detector', () => {
    const instance = engine();
    instance.push({ line: 'started' });
    expect(instance.flush()[0]!.anomalies).toBeUndefined();
  });

  it('reports classification and aggregation counters', () => {
    const instance = engine();
    instance.push({ line: 'ERROR: disk full on /dev/sda1' });
    instance.push({ line: 'INFO: started' });
    instance.flush();

    const stats = instance.stats;
    expect(stats.accepted).toBe(2);
    expect(stats.windowsClosed).toBe(1);
    expect(stats.severityCounts).toEqual({ error: 1, info: 1 });
    expect(stats.categoryCounts).toEqual({ storage: 1, lifecycle: 1 });
  });

  it('uses the clock when no timestamp is given and honours an explicit one', () => {
    const instance = engine();
    instance.push({ line: 'a' });
    instance.push({ line: 'a', timestamp: BASE - 1000 });

    const snapshots = instance.flush();
    expect(snapshots.map((snapshot) => snapshot.windowStart)).toEqual([BASE - 1000, BASE]);
  });
});
