import { describe, expect, it } from 'vitest';

import { BaselineAnomalyDetector } from '../../src/aggregation/AnomalyDetector';
import type {
  AggregatedBucket,
  AggregationSignal,
  AggregationSnapshot,
  DeviationSignal,
} from '../../src/aggregation/types';

/**
 * This detector reports deviations only. Narrowing keeps `score` where it
 * belongs: the union has an arm without one, and reaching for it would be a
 * compile error rather than an `undefined` in a chart.
 */
function deviations(signals: readonly AggregationSignal[]): readonly DeviationSignal[] {
  return signals.filter((signal): signal is DeviationSignal => signal.kind !== 'novelty');
}

function windowOf(counts: Readonly<Record<string, number>>): AggregationSnapshot {
  const buckets: AggregatedBucket[] = Object.entries(counts).map(([signature, count]) => ({
    key: `0\u0000${signature}`,
    signature,
    template: signature,
    groups: {},
    count,
    firstSeen: 0,
    lastSeen: 1,
    severityHistogram: {},
    categoryHistogram: {},
    sources: [],
    samples: [],
  }));

  return {
    windowStart: 0,
    windowEnd: 1000,
    buckets,
    eventCount: buckets.reduce((total, bucket) => total + bucket.count, 0),
    eventTypeCount: buckets.length,
  };
}

describe('BaselineAnomalyDetector', () => {
  it('stays silent while it learns a steady baseline', () => {
    const detector = new BaselineAnomalyDetector();
    for (let i = 0; i < 10; i += 1) {
      expect(detector.observe(windowOf({ A: 5 }))).toEqual([]);
    }
    expect(detector.trackedSignatures).toBe(1);
  });

  it('reports a spike once the baseline is warm', () => {
    const detector = new BaselineAnomalyDetector();
    for (let i = 0; i < 6; i += 1) detector.observe(windowOf({ A: 5 }));

    const signals = deviations(detector.observe(windowOf({ A: 50 })));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ signature: 'A', kind: 'spike', observed: 50, expected: 5 });
    expect(signals[0]!.score).toBeGreaterThan(3);
  });

  it('reports a drop when a signature goes silent', () => {
    const detector = new BaselineAnomalyDetector();
    for (let i = 0; i < 7; i += 1) detector.observe(windowOf({ A: 100 }));

    const signals = deviations(detector.observe(windowOf({ B: 1 })));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ signature: 'A', kind: 'drop', observed: 0, expected: 100 });
    expect(signals[0]!.score).toBeLessThan(-3);
  });

  it('does not judge a signature that is too rare to have a variance', () => {
    const detector = new BaselineAnomalyDetector();
    for (let i = 0; i < 8; i += 1) detector.observe(windowOf({ A: 1 }));
    expect(detector.observe(windowOf({ B: 1 }))).toEqual([]);
  });

  it('does not judge before the warm-up period ends', () => {
    const detector = new BaselineAnomalyDetector({ warmupWindows: 10 });
    for (let i = 0; i < 9; i += 1) detector.observe(windowOf({ A: 5 }));
    expect(detector.observe(windowOf({ A: 500 }))).toEqual([]);
  });

  it('sorts several signals by magnitude', () => {
    const detector = new BaselineAnomalyDetector({ warmupWindows: 3 });
    for (let i = 0; i < 4; i += 1) detector.observe(windowOf({ A: 5, B: 5 }));

    const signals = deviations(detector.observe(windowOf({ A: 20, B: 60 })));
    expect(signals.map((signal) => signal.signature)).toEqual(['B', 'A']);
    expect(Math.abs(signals[0]!.score)).toBeGreaterThan(Math.abs(signals[1]!.score));
  });

  it('honours stricter thresholds', () => {
    const detector = new BaselineAnomalyDetector({ warmupWindows: 3, spikeThreshold: 100 });
    for (let i = 0; i < 4; i += 1) detector.observe(windowOf({ A: 5 }));
    expect(detector.observe(windowOf({ A: 50 }))).toEqual([]);
  });

  it.each([0, -0.5, 1.5])('rejects alpha %s', (alpha) => {
    expect(() => new BaselineAnomalyDetector({ alpha })).toThrow(RangeError);
  });

  it('rejects impossible configuration', () => {
    expect(() => new BaselineAnomalyDetector({ warmupWindows: 0 })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ spikeThreshold: 0 })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ dropThreshold: -1 })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ minCount: -1 })).toThrow(RangeError);
  });

  it('rejects non-finite thresholds instead of silently never firing', () => {
    expect(() => new BaselineAnomalyDetector({ spikeThreshold: Number.NaN })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ dropThreshold: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
    expect(() => new BaselineAnomalyDetector({ minCount: Number.NaN })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ minCount: 1.5 })).toThrow(RangeError);
  });
});

/** A window at an explicit offset, so a gap between windows can be expressed. */
function windowAt(
  windowStart: number,
  counts: Readonly<Record<string, number>>,
  templateOf: (signature: string) => string = (signature) => signature,
): AggregationSnapshot {
  const buckets: AggregatedBucket[] = Object.entries(counts).map(([signature, count]) => ({
    key: `${windowStart}\u0000${signature}`,
    signature,
    template: templateOf(signature),
    groups: {},
    count,
    firstSeen: windowStart,
    lastSeen: windowStart + 1,
    severityHistogram: {},
    categoryHistogram: {},
    sources: [],
    samples: [],
  }));

  return {
    windowStart,
    windowEnd: windowStart + 1000,
    buckets,
    eventCount: buckets.reduce((total, bucket) => total + bucket.count, 0),
    eventTypeCount: buckets.length,
  };
}

describe('BaselineAnomalyDetector — the shape of the signal', () => {
  it('reports the template, never the signature, when a grouped signature goes silent', () => {
    // The signature of a grouped event type is `template\u0000group`, and the
    // silent branch used to hand that composite key to the `template` field while
    // the live branch handed the template. One field, two meanings: a consumer
    // that renders or matches it gets an invisible separator and a group value.
    const detector = new BaselineAnomalyDetector({ warmupWindows: 1, minCount: 0 });
    const template = 'disk read <*> bytes';

    for (let i = 0; i < 3; i += 1) {
      detector.observe(windowAt(i * 1000, { [`${template}\u0000hdfs`]: 100 }, () => template));
    }

    const [signal] = detector.observe(windowAt(3000, { alive: 1 }, () => 'alive'));
    expect(signal).toBeDefined();
    expect(signal!.kind).toBe('drop');
    expect(signal!.template).toBe(template);
    expect(signal!.template).not.toContain('\u0000');
  });
});
