import { describe, expect, it } from 'vitest';

import { BaselineAnomalyDetector } from '../../src/aggregation/AnomalyDetector';
import { NoveltyDetector } from '../../src/aggregation/NoveltyDetector';
import type { AggregatedBucket, AggregationSnapshot } from '../../src/aggregation/types';

function windowAt(
  index: number,
  counts: Readonly<Record<string, number>>,
  templateOf: (signature: string) => string = (signature) => signature,
): AggregationSnapshot {
  const buckets: AggregatedBucket[] = Object.entries(counts).map(([signature, count]) => ({
    key: `${index}\u0000${signature}`,
    signature,
    template: templateOf(signature),
    groups: {},
    count,
    firstSeen: index * 1000,
    lastSeen: index * 1000 + 1,
    severityHistogram: {},
    categoryHistogram: {},
    sources: [],
    samples: [],
  }));

  return {
    windowStart: index * 1000,
    windowEnd: index * 1000 + 1000,
    buckets,
    eventCount: buckets.reduce((total, bucket) => total + bucket.count, 0),
    eventTypeCount: buckets.length,
  };
}

/** What a caller does after `JSON.stringify` on the way to disk and back. */
function throughDisk(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('a baseline that survives a restart', () => {
  it('judges the next window exactly as the process that never restarted', () => {
    const original = new BaselineAnomalyDetector({ warmupWindows: 3, minCount: 1 });
    for (let index = 0; index < 6; index += 1) original.observe(windowAt(index, { A: 100 }));

    const restored = BaselineAnomalyDetector.fromSnapshot(throughDisk(original.toSnapshot()), {
      warmupWindows: 3,
      minCount: 1,
    });

    // The same window, judged by two detectors that share only a file.
    const spike = windowAt(6, { A: 400 });
    expect(restored.observe(spike)).toEqual(original.observe(spike));
  });

  it('keeps the window count, so a restart does not restart the warm-up', () => {
    const original = new BaselineAnomalyDetector({ warmupWindows: 5, minCount: 1 });
    for (let index = 0; index < 5; index += 1) original.observe(windowAt(index, { A: 50 }));

    const restored = BaselineAnomalyDetector.fromSnapshot(original.toSnapshot(), {
      warmupWindows: 5,
      minCount: 1,
    });

    // The first window after the restart is judged, not merely learned.
    expect(restored.observe(windowAt(5, { A: 50 }))).toEqual([]);
    expect(restored.observe(windowAt(6, { A: 500 }))[0]).toMatchObject({ kind: 'spike' });
  });

  it('carries the template, so a restored signal is readable', () => {
    const original = new BaselineAnomalyDetector({ warmupWindows: 1, minCount: 1 });
    const template = '[MainThread] poll <*>';
    original.observe(windowAt(0, { 'poll:1': 100 }, () => template));

    const restored = BaselineAnomalyDetector.fromSnapshot(original.toSnapshot(), {
      warmupWindows: 1,
      minCount: 1,
    });
    const [signal] = restored.observe(windowAt(1, { other: 1 }, () => 'other'));
    expect(signal).toMatchObject({ kind: 'drop', template });
  });

  it('writes a snapshot that names its own format', () => {
    const detector = new BaselineAnomalyDetector();
    detector.observe(windowAt(0, { A: 1 }));

    expect(detector.toSnapshot()).toMatchObject({
      version: 1,
      detector: 'baseline',
      windowsObserved: 1,
    });
  });

  it('refuses a snapshot from another detector', () => {
    const novelty = new NoveltyDetector();
    novelty.observe(windowAt(0, { A: 1 }));

    expect(() => BaselineAnomalyDetector.fromSnapshot(novelty.toSnapshot())).toThrow(TypeError);
    expect(() => NoveltyDetector.fromSnapshot(new BaselineAnomalyDetector().toSnapshot())).toThrow(
      TypeError,
    );
  });

  it('refuses a format version it does not know', () => {
    const snapshot = new BaselineAnomalyDetector().toSnapshot();

    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({ ...snapshot, version: 2 } as unknown),
    ).toThrow(/version/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({ ...snapshot, version: '1' } as unknown),
    ).toThrow(/version/);
  });

  it('refuses what is not a snapshot at all', () => {
    for (const value of [null, undefined, 42, 'snapshot', []]) {
      expect(() => BaselineAnomalyDetector.fromSnapshot(value)).toThrow(TypeError);
      expect(() => NoveltyDetector.fromSnapshot(value)).toThrow(TypeError);
    }
  });

  it('names the row and the field it refused', () => {
    const snapshot = new BaselineAnomalyDetector().toSnapshot();
    const row = { signature: 'A', template: 'A', mean: 1, variance: 1, observations: 1 };

    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [{ ...row, mean: Number.NaN }],
      } as unknown),
    ).toThrow(/baselines\[0\]\.mean/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [{ ...row, variance: -1 }],
      } as unknown),
    ).toThrow(/baselines\[0\]\.variance/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [{ ...row, observations: 0 }],
      } as unknown),
    ).toThrow(/baselines\[0\]\.observations/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [{ ...row, template: 7 }],
      } as unknown),
    ).toThrow(/baselines\[0\]\.template/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [row, { ...row, template: 'other' }],
      } as unknown),
    ).toThrow(/duplicate/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({ ...snapshot, baselines: 'none' } as unknown),
    ).toThrow(/baselines/);
    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({ ...snapshot, windowsObserved: -1 } as unknown),
    ).toThrow(/windowsObserved/);
  });

  it('refuses more rows than it is configured to hold, rather than dropping some', () => {
    const detector = new BaselineAnomalyDetector({ maxTrackedSignatures: 2 });
    detector.observe(windowAt(0, { A: 1, B: 1 }));

    expect(() =>
      BaselineAnomalyDetector.fromSnapshot(detector.toSnapshot(), { maxTrackedSignatures: 1 }),
    ).toThrow(/maxTrackedSignatures/);
  });

  it('bounds the baselines it keeps, forgetting the one silent longest', () => {
    const detector = new BaselineAnomalyDetector({ maxTrackedSignatures: 2 });
    detector.observe(windowAt(0, { A: 100 }));
    detector.observe(windowAt(1, { A: 100, B: 100 }));
    detector.observe(windowAt(2, { A: 100, B: 100, C: 100 }));

    expect(detector.trackedSignatures).toBe(2);
    expect(detector.stats).toEqual({ tracked: 2, evicted: 1 });
  });

  it('does not keep growing when every window brings a new signature', () => {
    // The defect this bound exists for: an unbounded map under `groupBy: host`
    // grows once per distinct value for the life of the process, and the silent
    // pass iterates all of it on every window.
    const detector = new BaselineAnomalyDetector({ maxTrackedSignatures: 10 });
    for (let index = 0; index < 500; index += 1) {
      detector.observe(windowAt(index, { [`host-${index}`]: 10 }));
    }

    expect(detector.trackedSignatures).toBe(10);
    expect(detector.stats.evicted).toBe(490);
  });

  it('re-learns an evicted signature instead of reporting a phantom drop', () => {
    const detector = new BaselineAnomalyDetector({
      maxTrackedSignatures: 2,
      warmupWindows: 1,
      minCount: 1,
    });
    detector.observe(windowAt(0, { A: 100 }));
    detector.observe(windowAt(1, { B: 100, C: 100 }));

    // A was evicted; its return is a first sighting, not a drop from a baseline
    // the detector no longer holds. B and C, still held, do report their own drop.
    const signals = detector.observe(windowAt(2, { A: 100 }));
    expect(signals.map((signal) => signal.signature)).not.toContain('A');
    expect(detector.trackedSignatures).toBe(2);
  });
});

describe('a novelty memory that survives a restart', () => {
  it('does not call a known type new after a restart', () => {
    const original = new NoveltyDetector();
    original.observe(windowAt(0, { A: 1 }));

    const restored = NoveltyDetector.fromSnapshot(throughDisk(original.toSnapshot()));
    expect(restored.observe(windowAt(1, { A: 1 }))).toEqual([]);
  });

  it('resumes the ageing clock, so a long gap still forgets', () => {
    const original = new NoveltyDetector({ retentionWindows: 5 });
    original.observe(windowAt(10, { A: 1 }));

    const restored = NoveltyDetector.fromSnapshot(original.toSnapshot(), { retentionWindows: 5 });
    expect(restored.observe(windowAt(12, { A: 1 }))).toEqual([]);

    const later = NoveltyDetector.fromSnapshot(original.toSnapshot(), { retentionWindows: 5 });
    expect(later.observe(windowAt(40, { A: 1 }))[0]).toMatchObject({ kind: 'novelty' });
  });

  it('writes a snapshot that names its own format and its clock', () => {
    const detector = new NoveltyDetector();
    detector.observe(windowAt(7, { A: 1 }));

    expect(detector.toSnapshot()).toMatchObject({
      version: 1,
      detector: 'novelty',
      windowIndex: 7,
      windowsObserved: 1,
    });
  });

  it('names the row and the field it refused', () => {
    const snapshot = new NoveltyDetector().toSnapshot();
    const row = { key: 'A', template: 'A', lastIndex: 1 };

    expect(() =>
      NoveltyDetector.fromSnapshot({ ...snapshot, seen: [{ ...row, key: '' }] } as unknown),
    ).toThrow(/seen\[0\]\.key/);
    expect(() =>
      NoveltyDetector.fromSnapshot({ ...snapshot, seen: [{ ...row, lastIndex: -3 }] } as unknown),
    ).toThrow(/seen\[0\]\.lastIndex/);
    expect(() =>
      NoveltyDetector.fromSnapshot({ ...snapshot, seen: [row, { ...row }] } as unknown),
    ).toThrow(/duplicate/);
    expect(() =>
      NoveltyDetector.fromSnapshot({
        ...snapshot,
        windowIndex: Number.POSITIVE_INFINITY,
      } as unknown),
    ).toThrow(/windowIndex/);
    expect(() => NoveltyDetector.fromSnapshot({ ...snapshot, seen: {} } as unknown)).toThrow(
      /seen/,
    );
  });

  it('refuses more types than it is configured to hold', () => {
    const detector = new NoveltyDetector({ maxTracked: 3 });
    detector.observe(windowAt(0, { A: 1, B: 1, C: 1 }));

    expect(() => NoveltyDetector.fromSnapshot(detector.toSnapshot(), { maxTracked: 2 })).toThrow(
      /maxTracked/,
    );
  });

  it('keeps the scope the snapshot was written with', () => {
    const detector = new NoveltyDetector({ scope: 'signature' });
    const snapshot = detector.toSnapshot();

    // Restoring without repeating the option cannot silently change what a
    // signature means: the rows are keyed by what the detector remembered.
    expect(NoveltyDetector.fromSnapshot(snapshot).scope).toBe('signature');
  });
});

describe('the bounds a snapshot is read against', () => {
  it('refuses a negative mean, which no series can have', () => {
    const snapshot = new BaselineAnomalyDetector().toSnapshot();

    expect(() =>
      BaselineAnomalyDetector.fromSnapshot({
        ...snapshot,
        baselines: [{ signature: 'A', template: 'A', mean: -1, variance: 0, observations: 3 }],
      } as unknown),
    ).toThrow(/baselines\[0\]\.mean/);
  });

  it('refuses a bound smaller than one', () => {
    expect(() => new BaselineAnomalyDetector({ maxTrackedSignatures: 0 })).toThrow(RangeError);
    expect(() => new BaselineAnomalyDetector({ maxTrackedSignatures: 1.5 })).toThrow(RangeError);
  });
});
