import { describe, expect, it } from 'vitest';

import { BaselineAnomalyDetector } from '../../src/aggregation/AnomalyDetector';
import { composeAnomalyHooks } from '../../src/aggregation/composeAnomalyHooks';
import { LogAggregationEngine } from '../../src/aggregation/LogAggregationEngine';
import { NoveltyDetector } from '../../src/aggregation/NoveltyDetector';
import type {
  AggregatedBucket,
  AggregationSnapshot,
  AnomalyHook,
} from '../../src/aggregation/types';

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

/** A hook that reports one fixed signal and records what it was shown. */
function spyHook(id: string, seen: AggregationSnapshot[]): AnomalyHook {
  return {
    observe(snapshot) {
      seen.push(snapshot);
      return [{ kind: 'novelty', signature: id, template: id, observed: 1, scope: 'template' }];
    },
  };
}

describe('composeAnomalyHooks', () => {
  it('asks every hook about the same window and keeps their order', () => {
    const first: AggregationSnapshot[] = [];
    const second: AggregationSnapshot[] = [];
    const hook = composeAnomalyHooks(spyHook('a', first), spyHook('b', second));
    const snapshot = windowAt(0, { A: 1 });

    expect(hook.observe(snapshot).map((signal) => signal.signature)).toEqual(['a', 'b']);
    expect(first).toEqual([snapshot]);
    expect(second).toEqual([snapshot]);
  });

  it('advances every hook, so one mechanism cannot starve another', () => {
    const novelty = new NoveltyDetector();
    const baseline = new BaselineAnomalyDetector({ warmupWindows: 1, minCount: 1 });
    const hook = composeAnomalyHooks(baseline, novelty);

    hook.observe(windowAt(0, { A: 100 }));
    expect(novelty.stats.tracked).toBe(1);
    expect(baseline.trackedSignatures).toBe(1);
  });

  it('reports both mechanisms in one array', () => {
    const hook = composeAnomalyHooks(
      new BaselineAnomalyDetector({ warmupWindows: 1, minCount: 1 }),
      new NoveltyDetector(),
    );

    hook.observe(windowAt(0, { A: 100 }));
    // `A` is new *and* its baseline is one window old with a flat series, so the
    // second window is both a first sighting of `B` and a drop of `A`.
    const signals = hook.observe(windowAt(1, { B: 100 }));
    expect(signals.map((signal) => signal.kind).sort()).toEqual(['drop', 'novelty']);
  });

  it('refuses an empty composition', () => {
    expect(() => composeAnomalyHooks()).toThrow(/at least one/);
  });

  it('refuses something that is not a hook', () => {
    expect(() => composeAnomalyHooks({} as unknown as AnomalyHook)).toThrow(/observe/);
    expect(() => composeAnomalyHooks(null as unknown as AnomalyHook)).toThrow(TypeError);
  });

  it('plugs into the engine as a single detector', () => {
    const engine = new LogAggregationEngine({
      aggregation: { windowMs: 1000 },
      anomalyDetector: composeAnomalyHooks(new NoveltyDetector()),
    });
    engine.push({ line: 'started', timestamp: 1, template: 'started' });

    const [window] = engine.flush();
    expect(window!.anomalies).toEqual([
      {
        kind: 'novelty',
        signature: 'started',
        template: 'started',
        observed: 1,
        scope: 'template',
      },
    ]);
  });
});
