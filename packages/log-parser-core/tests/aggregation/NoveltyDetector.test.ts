import { describe, expect, it } from 'vitest';

import { NoveltyDetector } from '../../src/aggregation/NoveltyDetector';
import type { AggregatedBucket, AggregationSnapshot } from '../../src/aggregation/types';

/**
 * A window at an explicit index, so that a gap between windows can be written
 * as a number instead of as a loop of empty calls.
 */
function windowAt(
  index: number,
  counts: Readonly<Record<string, number>>,
  options: {
    templateOf?: (signature: string) => string;
    groupsOf?: (signature: string) => Readonly<Record<string, string>>;
  } = {},
): AggregationSnapshot {
  const templateOf = options.templateOf ?? ((signature: string) => signature);
  const groupsOf = options.groupsOf ?? (() => ({}));

  const buckets: AggregatedBucket[] = Object.entries(counts).map(([signature, count]) => ({
    key: `${index}\u0000${signature}`,
    signature,
    template: templateOf(signature),
    groups: groupsOf(signature),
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

describe('NoveltyDetector', () => {
  it('reports a type the first time it is seen, and not the second', () => {
    const detector = new NoveltyDetector();

    const [signal] = detector.observe(windowAt(0, { A: 3 }));
    expect(signal).toEqual({
      kind: 'novelty',
      signature: 'A',
      template: 'A',
      observed: 3,
      scope: 'template',
    });

    expect(detector.observe(windowAt(1, { A: 3 }))).toEqual([]);
  });

  it('reports every new type in a window, heaviest first', () => {
    const detector = new NoveltyDetector();

    const signals = detector.observe(windowAt(0, { quiet: 2, loud: 900, middle: 40 }));
    expect(signals.map((signal) => signal.template)).toEqual(['loud', 'middle', 'quiet']);
  });

  it('reports a type it saw before the retention window had passed', () => {
    const detector = new NoveltyDetector({ retentionWindows: 5 });

    detector.observe(windowAt(0, { A: 1 }));
    expect(detector.observe(windowAt(5, { A: 1 }))).toEqual([]);
  });

  it('ages a type out by elapsed windows, not by calls', () => {
    // The two clocks differ the moment a caller skips silent windows: two calls
    // half an hour apart are two calls and 30 windows, and a memory measured in
    // calls would hold a type for a day of streams.
    const detector = new NoveltyDetector({ retentionWindows: 5 });

    detector.observe(windowAt(0, { A: 1 }));
    const [signal] = detector.observe(windowAt(50, { A: 1 }));
    expect(signal?.kind).toBe('novelty');
    expect(detector.stats.forgotten).toBe(1);
  });

  it('does not age a type out for a window that arrives out of order', () => {
    const detector = new NoveltyDetector({ retentionWindows: 3 });

    detector.observe(windowAt(10, { A: 1 }));
    expect(detector.observe(windowAt(2, { B: 1 }))).toHaveLength(1);
    // The clock is the newest window seen, so a late window cannot resurrect a
    // type that the newest window had already forgotten.
    expect(detector.observe(windowAt(11, { A: 1 }))).toEqual([]);
  });

  it('seeds without reporting while bootstrapping', () => {
    const detector = new NoveltyDetector({ bootstrapWindows: 2 });

    expect(detector.observe(windowAt(0, { A: 1 }))).toEqual([]);
    expect(detector.observe(windowAt(1, { A: 1, B: 1 }))).toEqual([]);
    expect(detector.stats.seeded).toBe(2);

    const signals = detector.observe(windowAt(2, { A: 1, B: 1, C: 1 }));
    expect(signals.map((signal) => signal.template)).toEqual(['C']);
  });

  it('admits a type below minCount without reporting it', () => {
    const detector = new NoveltyDetector({ minCount: 5 });

    expect(detector.observe(windowAt(0, { A: 1 }))).toEqual([]);
    // Admitted, so a later burst is not news — the type is no longer new.
    expect(detector.observe(windowAt(1, { A: 100 }))).toEqual([]);
  });

  it('bounds its memory and forgets the least recently seen type first', () => {
    const detector = new NoveltyDetector({ maxTracked: 2 });

    detector.observe(windowAt(0, { A: 1, B: 1 }));
    const [firstC] = detector.observe(windowAt(1, { C: 1 }));
    expect(firstC?.template).toBe('C');
    expect(detector.stats.tracked).toBe(2);
    expect(detector.stats.evicted).toBe(1);

    // A was the least recently seen, so A is the one that was forgotten.
    const [secondA] = detector.observe(windowAt(2, { A: 1 }));
    expect(secondA?.template).toBe('A');
  });

  it('tracks signatures instead of templates when groupBy is in play', () => {
    const grouped = {
      templateOf: () => 'disk read <*> bytes',
      groupsOf: (signature: string) => ({ service: signature }),
    };

    const byTemplate = new NoveltyDetector();
    expect(byTemplate.observe(windowAt(0, { hdfs: 4, s3: 6 }, grouped))).toHaveLength(1);

    const bySignature = new NoveltyDetector({ scope: 'signature' });
    const signals = bySignature.observe(windowAt(0, { hdfs: 4, s3: 6 }, grouped));
    expect(signals).toHaveLength(2);
    expect(signals.map((signal) => signal.signature)).toEqual(['s3', 'hdfs']);
    expect(signals[0]).toMatchObject({ scope: 'signature', template: 'disk read <*> bytes' });
  });

  it('sums the window over groups, and names the heaviest bucket', () => {
    const detector = new NoveltyDetector();
    const [signal] = detector.observe(
      windowAt(
        0,
        { hdfs: 4, s3: 6 },
        { templateOf: () => 'disk read <*> bytes', groupsOf: (key) => ({ service: key }) },
      ),
    );

    expect(signal).toMatchObject({
      template: 'disk read <*> bytes',
      signature: 's3',
      observed: 10,
      scope: 'template',
    });
  });

  it('reports a template once even when two groups carry it in one window', () => {
    const detector = new NoveltyDetector();
    const snapshot = windowAt(
      0,
      { hdfs: 4, s3: 6 },
      { templateOf: () => 'disk read <*> bytes', groupsOf: (key) => ({ service: key }) },
    );

    expect(detector.observe(snapshot)).toHaveLength(1);
    expect(detector.stats.reports).toBe(1);
  });

  it('counts what it did', () => {
    const detector = new NoveltyDetector({ retentionWindows: 1 });
    detector.observe(windowAt(0, { A: 1, B: 1 }));
    detector.observe(windowAt(5, { B: 1, C: 1 }));

    expect(detector.stats).toEqual({
      tracked: 2,
      // A and B in the first window, then B again (it had been forgotten) and C.
      reports: 4,
      seeded: 0,
      forgotten: 2,
      evicted: 0,
    });
  });

  it('rejects configuration that cannot mean anything', () => {
    expect(() => new NoveltyDetector({ retentionWindows: 0 })).toThrow(RangeError);
    expect(() => new NoveltyDetector({ maxTracked: 0 })).toThrow(RangeError);
    expect(() => new NoveltyDetector({ bootstrapWindows: -1 })).toThrow(RangeError);
    expect(() => new NoveltyDetector({ minCount: -1 })).toThrow(RangeError);
    expect(() => new NoveltyDetector({ scope: 'template-or-signature' as 'template' })).toThrow(
      RangeError,
    );
  });

  it('accepts a snapshot whose geometry cannot supply a window index', () => {
    // A hand-built snapshot with no width (or a zero-width one) is not a reason
    // to stop ageing; the detector falls back to counting the windows it sees.
    const detector = new NoveltyDetector({ retentionWindows: 2 });
    const flat: AggregationSnapshot = {
      windowStart: 0,
      windowEnd: 0,
      buckets: [],
      eventCount: 0,
      eventTypeCount: 0,
    };

    detector.observe(windowAt(0, { A: 1 }));
    detector.observe(flat);
    detector.observe(flat);
    detector.observe(flat);
    const [signal] = detector.observe(windowAt(0, { A: 1 }));
    expect(signal?.kind).toBe('novelty');
  });
});

describe('NoveltyDetector — the order and the edges of its memory', () => {
  it('reports its size', () => {
    const detector = new NoveltyDetector();
    expect(detector.trackedTypes).toBe(0);
    detector.observe(windowAt(0, { A: 1, B: 1 }));
    expect(detector.trackedTypes).toBe(2);
  });

  it('names the heaviest group even when the tie is alphabetical', () => {
    // Two groups of one template with the same count: the heavier bucket cannot
    // be decided by count, so the earlier signature wins — deterministically, so
    // the same window always names the same bucket.
    const detector = new NoveltyDetector();
    const [signal] = detector.observe(
      windowAt(
        0,
        { s3: 6, hdfs: 6 },
        { templateOf: () => 'disk read <*> bytes', groupsOf: (key) => ({ service: key }) },
      ),
    );
    expect(signal).toMatchObject({ signature: 'hdfs', observed: 12 });
  });

  it('breaks a tie in the report order by signature', () => {
    // Signature scope: two first sightings of one template, same volume. The
    // order has to be stable or two runs of the same window disagree.
    const detector = new NoveltyDetector({ scope: 'signature' });
    const signals = detector.observe(
      windowAt(
        0,
        { zulu: 5, alpha: 5 },
        { templateOf: () => 'disk read <*> bytes', groupsOf: (key) => ({ service: key }) },
      ),
    );
    expect(signals.map((signal) => signal.signature)).toEqual(['alpha', 'zulu']);
  });

  it('does not extend a memory for a window it has already seen', () => {
    const detector = new NoveltyDetector({ retentionWindows: 2 });
    const snapshot = windowAt(0, { A: 1 });

    expect(detector.observe(snapshot)).toHaveLength(1);
    // The same window again: no second report, and no fresh expiry either.
    expect(detector.observe(snapshot)).toEqual([]);
    const [signal] = detector.observe(windowAt(3, { A: 1 }));
    expect(signal?.kind).toBe('novelty');
  });

  it('refuses a snapshot whose scope it cannot read', () => {
    const snapshot = new NoveltyDetector().toSnapshot();

    expect(() => NoveltyDetector.fromSnapshot({ ...snapshot, scope: 'hosts' } as unknown)).toThrow(
      /scope/,
    );
    expect(() => NoveltyDetector.fromSnapshot(snapshot, { scope: 'signature' })).toThrow(/scope/);
  });
});

describe('NoveltyDetector — which group the signal names', () => {
  it('keeps the first group when the later ones are lighter or later alphabetically', () => {
    const grouped = {
      templateOf: () => 'disk read <*> bytes',
      groupsOf: (key: string) => ({ service: key }),
    };

    const lighter = new NoveltyDetector();
    const [first] = lighter.observe(windowAt(0, { s3: 6, hdfs: 4 }, grouped));
    expect(first).toMatchObject({ signature: 's3', observed: 10 });

    const later = new NoveltyDetector();
    const [second] = later.observe(windowAt(0, { hdfs: 6, s3: 6 }, grouped));
    expect(second).toMatchObject({ signature: 'hdfs', observed: 12 });
  });
});
