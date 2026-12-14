/**
 * Novelty detection: the first sight of an event type.
 *
 * A baseline detector answers "is this event type louder or quieter than usual".
 * It cannot answer "is this event type new", because the first sighting is what
 * *creates* the baseline — the very observation that would be the most
 * interesting one is the one that is silently filed as history. The two
 * questions need different mechanisms: one needs a mean and a variance, the
 * other needs a bounded memory of what has been seen and an age beyond which a
 * memory is no longer a memory.
 *
 * The bound matters as much as the memory. An unbounded seen-set under a
 * `groupBy` dimension that is unique per line is a leak; an ageing rule that
 * counts calls instead of windows forgets half an hour of stream after two
 * events. So this detector holds at most `maxTracked` keys, ages them by
 * *elapsed window indices* taken from the snapshot's own geometry, and forgets
 * the least recently seen key first when it is full.
 *
 * What it does not do is stated rather than implied: a type unseen for longer
 * than `retentionWindows` reports novelty again, because it is no longer
 * distinguishable from a type never seen. That is the honest cost of a bounded
 * memory, and `retentionWindows` is the knob that buys it back.
 */

import {
  DETECTOR_STATE_VERSION,
  readDetector,
  readInteger,
  readRecord,
  readRows,
  readString,
  readVersion,
  readWithinBound,
  type NoveltyState,
} from './detectorState';
import type { AggregationSnapshot, AnomalyHook, NoveltySignal } from './types';

/** Which key the memory tracks. */
export type NoveltyScope = 'template' | 'signature';

/** Options for {@link NoveltyDetector}. */
export interface NoveltyDetectorOptions {
  /**
   * `'template'` (default) reports a new *event type*; `'signature'` also
   * reports a known event type arriving from a new group-by value, which is the
   * difference between "a request path I have never seen" and "a host I have
   * never seen".
   */
  readonly scope?: NoveltyScope;
  /**
   * Windows a sighting is remembered for. A type last seen in window `i` is
   * remembered through window `i + retentionWindows`. Defaults to 720, which is
   * twelve hours of one-minute windows.
   */
  readonly retentionWindows?: number;
  /** Most keys held at once. Defaults to 10,000. */
  readonly maxTracked?: number;
  /**
   * Windows observed at the start during which types are remembered but not
   * reported. Defaults to 0. A detector attached to a system that is already
   * running reports every type in its first window; set this to the warm-up the
   * deployment can afford.
   */
  readonly bootstrapWindows?: number;
  /** Fewest events in the window that make a first sight worth reporting. Defaults to 1. */
  readonly minCount?: number;
}

/** Counters describing what the detector did. */
export interface NoveltyStats {
  /** Keys currently remembered. */
  readonly tracked: number;
  /** Novelty signals emitted. */
  readonly reports: number;
  /** Types remembered without a signal because of `bootstrapWindows`. */
  readonly seeded: number;
  /** Keys whose sighting aged out. */
  readonly forgotten: number;
  /** Keys dropped to stay within `maxTracked`. */
  readonly evicted: number;
}

const DEFAULT_RETENTION = 720;
const DEFAULT_MAX_TRACKED = 10_000;
const DEFAULT_MIN_COUNT = 1;

interface Remembered {
  readonly template: string;
  lastIndex: number;
  /** Window index this key currently expires at. */
  expiry: number;
  /** The bucket `expiry` names, held so a re-sighting can leave it in O(1). */
  bucket: Set<string>;
}

interface Group {
  template: string;
  count: number;
  heaviestSignature: string;
  heaviestCount: number;
}

/** Bounded, ageing memory of event types. */
export class NoveltyDetector implements AnomalyHook {
  /** Which key this detector remembers. Part of the state, so it is written down. */
  readonly scope: NoveltyScope;
  private readonly retentionWindows: number;
  private readonly maxTracked: number;
  private readonly bootstrapWindows: number;
  private readonly minCount: number;

  private readonly seen = new Map<string, Remembered>();
  /**
   * Expiry window index to the keys that stop being remembered then.
   *
   * One index serves both jobs: the smallest expiry bucket is the least
   * recently seen key, so capacity eviction and ageing cannot disagree about
   * what "oldest" means.
   */
  private readonly expiries = new Map<number, Set<string>>();

  /** Newest window index observed; never moves backwards. */
  private clock = 0;
  /** Windows observed, for the bootstrap rule. */
  private windows = 0;

  private reports = 0;
  private seeded = 0;
  private forgotten = 0;
  private evicted = 0;

  constructor(options: NoveltyDetectorOptions = {}) {
    this.scope = options.scope ?? 'template';
    if (this.scope !== 'template' && this.scope !== 'signature') {
      throw new RangeError("Novelty detector scope must be 'template' or 'signature'");
    }

    this.retentionWindows = options.retentionWindows ?? DEFAULT_RETENTION;
    this.maxTracked = options.maxTracked ?? DEFAULT_MAX_TRACKED;
    this.bootstrapWindows = options.bootstrapWindows ?? 0;
    this.minCount = options.minCount ?? DEFAULT_MIN_COUNT;

    if (!Number.isInteger(this.retentionWindows) || this.retentionWindows < 1) {
      throw new RangeError('Novelty detector retentionWindows must be an integer >= 1');
    }
    if (!Number.isInteger(this.maxTracked) || this.maxTracked < 1) {
      throw new RangeError('Novelty detector maxTracked must be an integer >= 1');
    }
    if (!Number.isInteger(this.bootstrapWindows) || this.bootstrapWindows < 0) {
      throw new RangeError('Novelty detector bootstrapWindows must be an integer >= 0');
    }
    if (!Number.isInteger(this.minCount) || this.minCount < 0) {
      throw new RangeError('Novelty detector minCount must be an integer >= 0');
    }
  }

  /** Keys currently remembered. */
  get trackedTypes(): number {
    return this.seen.size;
  }

  get stats(): NoveltyStats {
    return {
      tracked: this.seen.size,
      reports: this.reports,
      seeded: this.seeded,
      forgotten: this.forgotten,
      evicted: this.evicted,
    };
  }

  observe(snapshot: AggregationSnapshot): readonly NoveltySignal[] {
    const index = this.advanceClock(snapshot);
    this.windows += 1;
    const bootstrapping = this.windows <= this.bootstrapWindows;

    // Group the window by remembered key first: one template split across four
    // groups is one event type, and its volume is the sum, not the first group's.
    const groups = new Map<string, Group>();
    for (const bucket of snapshot.buckets) {
      const key = this.scope === 'template' ? bucket.template : bucket.signature;
      const current = groups.get(key);
      if (!current) {
        groups.set(key, {
          template: bucket.template,
          count: bucket.count,
          heaviestSignature: bucket.signature,
          heaviestCount: bucket.count,
        });
        continue;
      }
      current.count += bucket.count;
      if (isHeavier(bucket.count, bucket.signature, current)) {
        current.heaviestSignature = bucket.signature;
        current.heaviestCount = bucket.count;
      }
    }

    const signals: NoveltySignal[] = [];
    for (const [key, group] of groups) {
      const known = this.seen.get(key);
      if (known) {
        this.touch(key, known, index);
        continue;
      }

      if (bootstrapping) {
        this.seeded += 1;
      } else if (group.count >= this.minCount) {
        this.reports += 1;
        signals.push({
          kind: 'novelty',
          signature: group.heaviestSignature,
          template: group.template,
          observed: group.count,
          scope: this.scope,
        });
      }

      this.admit(key, group.template, index);
    }

    // Heaviest first: with no sigma to sort by, volume is what makes a first
    // sighting worth reading. Ties are broken by name so the order is stable.
    return signals.sort(
      (a, b) =>
        b.observed - a.observed ||
        compareStrings(a.template, b.template) ||
        compareStrings(a.signature, b.signature),
    );
  }

  /** Serialize the memory, so a restart does not greet every type as new. */
  toSnapshot(): NoveltyState {
    return {
      version: DETECTOR_STATE_VERSION,
      detector: 'novelty',
      scope: this.scope,
      windowIndex: this.clock,
      windowsObserved: this.windows,
      seen: [...this.seen].map(([key, row]) => ({
        key,
        template: row.template,
        lastIndex: row.lastIndex,
      })),
    };
  }

  /** Rebuild a detector from {@link toSnapshot}, refusing a body it cannot trust. */
  static fromSnapshot(state: unknown, options: NoveltyDetectorOptions = {}): NoveltyDetector {
    const record = readRecord(state, 'novelty snapshot');
    readVersion(record);
    readDetector(record, 'novelty');

    const scope = record['scope'];
    if (scope !== 'template' && scope !== 'signature') {
      throw new TypeError(`novelty snapshot scope must be 'template' or 'signature'`);
    }
    if (options.scope !== undefined && options.scope !== scope) {
      throw new TypeError(
        `novelty snapshot was written with scope '${scope}', not '${options.scope}'`,
      );
    }

    const windowIndex = readInteger(record['windowIndex'], 'windowIndex', 0);
    const windowsObserved = readInteger(record['windowsObserved'], 'windowsObserved', 0);

    const detector = new NoveltyDetector({ ...options, scope });
    const rows = readRows(record['seen'], 'seen');
    readWithinBound(rows.length, detector.maxTracked, 'maxTracked', 'types');

    const restored = rows.map((row, index) => ({
      key: readString(row['key'], `seen[${index}].key`),
      template: readString(row['template'], `seen[${index}].template`),
      lastIndex: readInteger(row['lastIndex'], `seen[${index}].lastIndex`, 0),
    }));

    let newest = windowIndex;
    // Ascending by sighting, so the expiry buckets keep the order the purge and
    // the eviction rule rely on: a snapshot written by any other order restores
    // into the same behaviour.
    for (const row of [...restored].sort((a, b) => a.lastIndex - b.lastIndex)) {
      if (detector.seen.has(row.key)) {
        throw new TypeError(`duplicate key ${JSON.stringify(row.key)} in seen`);
      }
      const expiry = row.lastIndex + detector.retentionWindows + 1;
      const bucket = detector.bucketAt(expiry);
      bucket.add(row.key);
      detector.seen.set(row.key, { ...row, expiry, bucket });
      newest = Math.max(newest, row.lastIndex);
    }

    detector.clock = newest;
    detector.windows = windowsObserved;
    return detector;
  }

  /**
   * Move the ageing clock to this window's index, forgetting what has expired.
   *
   * The index comes from the snapshot's own geometry rather than from a call
   * counter, so a caller that skips silent windows (`emptyWindows: 'skip'`)
   * still ages its memory by real time. A snapshot with no usable width falls
   * back to counting windows, and a late window never moves the clock backwards.
   */
  private advanceClock(snapshot: AggregationSnapshot): number {
    const width = snapshot.windowEnd - snapshot.windowStart;
    const proposed =
      Number.isFinite(width) && width > 0 && Number.isFinite(snapshot.windowStart)
        ? Math.floor(snapshot.windowStart / width)
        : this.clock + 1;
    const index = Math.max(proposed, this.clock);
    this.purge(index);
    this.clock = index;
    return index;
  }

  private purge(index: number): void {
    // The map is ascending by construction, so the windows that have expired are
    // a prefix of it and this walks them, not the whole memory.
    for (const [expiry, keys] of this.expiries) {
      if (expiry > index) break;
      this.expiries.delete(expiry);
      for (const key of keys) {
        this.seen.delete(key);
        this.forgotten += 1;
      }
    }
  }

  private touch(key: string, row: Remembered, index: number): void {
    // A window observed twice must not extend the memory of what it contains.
    if (index <= row.lastIndex) return;

    const previous = row.expiry;
    row.bucket.delete(key);
    if (row.bucket.size === 0) this.expiries.delete(previous);

    const expiry = index + this.retentionWindows + 1;
    const bucket = this.bucketAt(expiry);
    bucket.add(key);
    row.bucket = bucket;
    row.expiry = expiry;
    row.lastIndex = index;
  }

  private admit(key: string, template: string, index: number): void {
    if (this.seen.size >= this.maxTracked) this.evictOldest();
    const expiry = index + this.retentionWindows + 1;
    const bucket = this.bucketAt(expiry);
    bucket.add(key);
    this.seen.set(key, { template, lastIndex: index, expiry, bucket });
  }

  /**
   * Drop the key whose sighting is oldest: one key from the first bucket.
   *
   * The first bucket holds the smallest expiry index, because `expiries` is
   * ascending — a bucket is only ever created for a window at or after the
   * newest one seen. So eviction needs no scan, and it drops the key that is
   * also the one silent longest.
   */
  private evictOldest(): void {
    for (const [expiry, keys] of this.expiries) {
      for (const key of keys) {
        keys.delete(key);
        this.seen.delete(key);
        this.evicted += 1;
        break;
      }
      if (keys.size === 0) this.expiries.delete(expiry);
      break;
    }
  }

  private bucketAt(expiry: number): Set<string> {
    const existing = this.expiries.get(expiry);
    if (existing) return existing;
    const created = new Set<string>();
    this.expiries.set(expiry, created);
    return created;
  }
}

/** Locale-independent: a snapshot must restore into the same order on any machine. */
function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Heavier bucket wins; a tie goes to the earlier signature. */
function isHeavier(count: number, signature: string, current: Group): boolean {
  if (count !== current.heaviestCount) return count > current.heaviestCount;
  return signature < current.heaviestSignature;
}
