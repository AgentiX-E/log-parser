/**
 * Time-window aggregator.
 *
 * Windows are epoch-aligned (`floor(ts / windowMs)`), so a one-minute window
 * always starts on a minute boundary and two processes aggregating the same
 * stream agree on bucket boundaries without coordination.
 *
 * Out-of-order events are handled with a watermark rather than by guessing: an
 * event whose window is still open lands in that window, and an event whose
 * window has already been emitted is dropped and counted. `allowedLatenessMs`
 * moves the point at which windows are closed, which is the only correct place
 * to absorb jitter.
 */

import type {
  AggregatedBucket,
  AggregationConfig,
  AggregationEvent,
  AggregationSnapshot,
  AggregationStats,
} from './types';

/** Separator used inside a signature. U+0000 cannot appear in a log template. */
const SEP = '\u0000';

/** Signature of the catch-all bucket. */
const OVERFLOW_SIGNATURE = `${SEP}__overflow__`;

interface MutableBucket {
  readonly signature: string;
  readonly template: string;
  readonly groups: Record<string, string>;
  count: number;
  firstSeen: number;
  lastSeen: number;
  readonly severity: Record<string, number>;
  readonly category: Record<string, number>;
  readonly sources: Set<string>;
  readonly samples: string[];
  readonly overflowedTypes?: Set<string>;
}

interface MutableWindow {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly buckets: Map<string, MutableBucket>;
  /** Distinct non-overflow event types, maintained incrementally. */
  distinct: number;
}

/** Default number of distinct event types per window before overflow kicks in. */
const DEFAULT_MAX_EVENT_TYPES = 10_000;

/** Default number of raw samples retained per bucket. */
const DEFAULT_MAX_SAMPLES = 3;

/**
 * Collapse events into per-window, per-event-type buckets.
 *
 * The aggregator is synchronous and single-threaded by design: it is cheap
 * enough (a hash lookup per event) that parallelism belongs at the shard level,
 * not inside the counting loop.
 */
export class TimeWindowAggregator {
  private readonly windowMs: number;
  private readonly allowedLatenessMs: number;
  private readonly groupBy: readonly string[];
  private readonly maxEventTypes: number;
  private readonly maxSamples: number;

  private readonly windows = new Map<number, MutableWindow>();
  private closedThrough = Number.NEGATIVE_INFINITY;

  private accepted = 0;
  private lateDropped = 0;
  private overflowMerged = 0;
  private windowsClosed = 0;

  constructor(config: AggregationConfig) {
    if (!Number.isFinite(config.windowMs) || config.windowMs <= 0) {
      throw new RangeError('Aggregation windowMs must be a positive number');
    }
    const lateness = config.allowedLatenessMs ?? 0;
    if (!Number.isFinite(lateness) || lateness < 0) {
      throw new RangeError('Aggregation allowedLatenessMs must be a non-negative number');
    }

    this.windowMs = config.windowMs;
    this.allowedLatenessMs = lateness;
    this.groupBy = [...(config.groupBy ?? [])];
    this.maxEventTypes = config.maxEventTypesPerWindow ?? DEFAULT_MAX_EVENT_TYPES;
    this.maxSamples = config.maxSamplesPerBucket ?? DEFAULT_MAX_SAMPLES;

    if (this.maxEventTypes <= 0) {
      throw new RangeError('Aggregation maxEventTypesPerWindow must be positive');
    }
    if (this.maxSamples < 0) {
      throw new RangeError('Aggregation maxSamplesPerBucket must be non-negative');
    }
  }

  /** Add one event. Throws on a non-finite timestamp rather than guessing a time. */
  add(event: AggregationEvent): void {
    if (!Number.isFinite(event.timestamp)) {
      throw new RangeError('Aggregation event timestamp must be a finite epoch value');
    }

    const index = Math.floor(event.timestamp / this.windowMs);
    const start = index * this.windowMs;
    const end = start + this.windowMs;

    if (end <= this.closedThrough) {
      this.lateDropped += 1;
      return;
    }

    const window = this.windowFor(index, start, end);
    const groups = this.pickGroups(event.attributes);
    const signature = buildSignature(event.template, this.groupBy, groups);

    let bucket = window.buckets.get(signature);
    if (!bucket) {
      if (signature !== OVERFLOW_SIGNATURE && window.distinct >= this.maxEventTypes) {
        bucket = this.overflowBucket(window);
        bucket.overflowedTypes?.add(signature);
        this.overflowMerged += 1;
      } else {
        bucket = createBucket(signature, event.template, groups);
        window.buckets.set(signature, bucket);
        window.distinct += 1;
      }
    }

    record(bucket, event, this.maxSamples);
    this.accepted += 1;
  }

  /** Add many events in order. */
  addAll(events: readonly AggregationEvent[]): void {
    for (const event of events) this.add(event);
  }

  /**
   * Move the watermark to `now` and return every window that has become closed.
   *
   * A window closes once `now >= windowEnd + allowedLatenessMs`. Closed windows
   * are returned in ascending order and cannot accept further events.
   */
  advance(now: number): AggregationSnapshot[] {
    if (!Number.isFinite(now)) throw new RangeError('Aggregation watermark must be finite');

    const cutoff = now - this.allowedLatenessMs;
    const closing: MutableWindow[] = [];
    for (const window of this.windows.values()) {
      if (window.end <= cutoff) closing.push(window);
    }
    return this.emit(closing);
  }

  /** Close every open window, whatever the watermark says. */
  flush(): AggregationSnapshot[] {
    return this.emit([...this.windows.values()]);
  }

  /** Read the open windows without closing them. */
  peek(): AggregationSnapshot[] {
    return [...this.windows.values()]
      .sort((a, b) => a.start - b.start)
      .map((window) => toSnapshot(window));
  }

  /** Snapshot of a single open window, identified by any timestamp inside it. */
  peekAt(timestamp: number): AggregationSnapshot | undefined {
    const window = this.windows.get(Math.floor(timestamp / this.windowMs));
    return window ? toSnapshot(window) : undefined;
  }

  /** Counters since construction. */
  get stats(): AggregationStats {
    return {
      accepted: this.accepted,
      lateDropped: this.lateDropped,
      overflowMerged: this.overflowMerged,
      windowsClosed: this.windowsClosed,
    };
  }

  private windowFor(index: number, start: number, end: number): MutableWindow {
    const existing = this.windows.get(index);
    if (existing) return existing;

    const created: MutableWindow = { index, start, end, buckets: new Map(), distinct: 0 };
    this.windows.set(index, created);
    return created;
  }

  private overflowBucket(window: MutableWindow): MutableBucket {
    const existing = window.buckets.get(OVERFLOW_SIGNATURE);
    if (existing) return existing;

    const created: MutableBucket = {
      signature: OVERFLOW_SIGNATURE,
      template: '<overflow>',
      groups: {},
      count: 0,
      firstSeen: Number.POSITIVE_INFINITY,
      lastSeen: Number.NEGATIVE_INFINITY,
      severity: {},
      category: {},
      sources: new Set(),
      samples: [],
      overflowedTypes: new Set(),
    };
    window.buckets.set(OVERFLOW_SIGNATURE, created);
    return created;
  }

  private pickGroups(
    attributes: Readonly<Record<string, string>> | undefined,
  ): Record<string, string> {
    const groups: Record<string, string> = {};
    if (!attributes) return groups;

    for (const key of this.groupBy) {
      const value = attributes[key];
      if (value !== undefined) groups[key] = value;
    }
    return groups;
  }

  private emit(closing: readonly MutableWindow[]): AggregationSnapshot[] {
    if (closing.length === 0) return [];

    const ordered = [...closing].sort((a, b) => a.start - b.start);
    const snapshots = ordered.map((window) => {
      this.windows.delete(window.index);
      // Windows are emitted in start order, so `end` is strictly increasing.
      this.closedThrough = window.end;
      this.windowsClosed += 1;
      return toSnapshot(window);
    });
    return snapshots;
  }
}

/** Build the event signature for a template plus its group-by values. */
export function buildSignature(
  template: string,
  groupBy: readonly string[],
  groups: Readonly<Record<string, string>>,
): string {
  if (groupBy.length === 0) return template;
  return [template, ...groupBy.map((key) => groups[key] ?? '')].join(SEP);
}

function createBucket(
  signature: string,
  template: string,
  groups: Record<string, string>,
): MutableBucket {
  return {
    signature,
    template,
    groups,
    count: 0,
    firstSeen: Number.POSITIVE_INFINITY,
    lastSeen: Number.NEGATIVE_INFINITY,
    severity: {},
    category: {},
    sources: new Set(),
    samples: [],
  };
}

function record(bucket: MutableBucket, event: AggregationEvent, maxSamples: number): void {
  bucket.count += 1;
  if (event.timestamp < bucket.firstSeen) bucket.firstSeen = event.timestamp;
  if (event.timestamp > bucket.lastSeen) bucket.lastSeen = event.timestamp;

  const severity = event.severity ?? 'unknown';
  bucket.severity[severity] = (bucket.severity[severity] ?? 0) + 1;

  const category = event.category ?? 'unknown';
  bucket.category[category] = (bucket.category[category] ?? 0) + 1;

  if (event.source) bucket.sources.add(event.source);
  if (bucket.samples.length < maxSamples) bucket.samples.push(event.line);
}

function toSnapshot(window: MutableWindow): AggregationSnapshot {
  const buckets = [...window.buckets.values()]
    .map((bucket) => toBucket(window.start, bucket))
    .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature));

  const eventCount = buckets.reduce((total, bucket) => total + bucket.count, 0);

  return {
    windowStart: window.start,
    windowEnd: window.end,
    buckets,
    eventCount,
    eventTypeCount: window.distinct,
  };
}

function toBucket(windowStart: number, bucket: MutableBucket): AggregatedBucket {
  const result: AggregatedBucket = {
    key: `${windowStart}${SEP}${bucket.signature}`,
    signature: bucket.signature,
    template: bucket.template,
    groups: { ...bucket.groups },
    count: bucket.count,
    firstSeen: bucket.firstSeen,
    lastSeen: bucket.lastSeen,
    severityHistogram: { ...bucket.severity },
    categoryHistogram: { ...bucket.category },
    sources: [...bucket.sources].sort(),
    samples: [...bucket.samples],
  };

  if (bucket.overflowedTypes) {
    return { ...result, overflow: true, overflowedTypes: bucket.overflowedTypes.size };
  }
  return result;
}
