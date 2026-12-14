/**
 * Aggregation data model.
 *
 * "Log aggregation" in the industry sense means: collapse millions of lines into
 * a small number of *event types*, count them per time window, and keep enough
 * dimensions (service, host, severity, category) to answer "what changed".
 *
 * The unit of aggregation is therefore an *event type*, identified by a template
 * plus the group-by values, never by the raw line. Severity and category are
 * carried as histograms inside the bucket instead of being part of its identity:
 * a template does not change identity because one instance happened to be logged
 * at WARN, and splitting the bucket would destroy the count series that anomaly
 * detection needs.
 */

import type { LogSeverity } from '../classification/SeverityClassifier';

/** A single event to aggregate. */
export interface AggregationEvent {
  /** The line itself; used only for samples. */
  readonly line: string;
  /** Epoch milliseconds. */
  readonly timestamp: number;
  /** Template that identifies the event type. Callers should prefer the parser's abstract template. */
  readonly template: string;
  readonly severity?: LogSeverity;
  readonly category?: string;
  /** Originating service, file or agent. */
  readonly source?: string;
  /** Values for the configured group-by dimensions. */
  readonly attributes?: Readonly<Record<string, string>>;
}

/** Aggregation hyperparameters. */
export interface AggregationConfig {
  /** Window width in milliseconds. Windows are epoch-aligned. */
  readonly windowMs: number;
  /**
   * How long a window stays writable after it ends. `advance()` only closes a
   * window once `now >= windowEnd + allowedLatenessMs`, which is what makes
   * out-of-order events land in the window they belong to.
   */
  readonly allowedLatenessMs?: number;
  /** Attribute keys that split a template into separate buckets. */
  readonly groupBy?: readonly string[];
  /** Distinct event types tracked per window before an overflow bucket absorbs the rest. */
  readonly maxEventTypesPerWindow?: number;
  /** Raw lines retained per bucket, for inspection. */
  readonly maxSamplesPerBucket?: number;
  /**
   * Whether a window that carried no events is still emitted, as a snapshot with
   * no buckets. Defaults to `'emit'`.
   *
   * A series that omits silent windows cannot answer "did this stop?", which is
   * the question a baseline exists to answer: the absence of a point is
   * indistinguishable from the absence of a signal. `'skip'` restores the older
   * behaviour for a caller that only wants the windows that had traffic.
   */
  readonly emptyWindows?: 'emit' | 'skip';
  /**
   * Most silent windows one `advance()` may mint. Defaults to 10,000.
   *
   * The bound never drops a window that carried events: after a long pause the
   * result is every busy window in the range, plus the most recent silent ones.
   */
  readonly maxEmptyWindowsPerAdvance?: number;
}

/** One aggregated event type inside one window. */
export interface AggregatedBucket {
  /** Unique inside a snapshot: `windowStart` plus the event signature. */
  readonly key: string;
  /**
   * Stable identity of the event type across windows: the template plus the
   * group-by values, joined by `\u0000`. Treat it as an opaque key.
   */
  readonly signature: string;
  readonly template: string;
  /** Group-by values for this bucket. Empty when no dimensions are configured. */
  readonly groups: Readonly<Record<string, string>>;
  readonly count: number;
  readonly firstSeen: number;
  readonly lastSeen: number;
  readonly severityHistogram: Readonly<Record<string, number>>;
  readonly categoryHistogram: Readonly<Record<string, number>>;
  readonly sources: readonly string[];
  readonly samples: readonly string[];
  /** True for the catch-all bucket created when `maxEventTypesPerWindow` is exceeded. */
  readonly overflow?: boolean;
  /** Distinct event types absorbed by this overflow bucket. */
  readonly overflowedTypes?: number;
}

/** A closed (or in-progress) time window. */
export interface AggregationSnapshot {
  readonly windowStart: number;
  readonly windowEnd: number;
  /** Buckets ordered by descending count, then by signature for stability. */
  readonly buckets: readonly AggregatedBucket[];
  /** Total events in the window, including those merged into the overflow bucket. */
  readonly eventCount: number;
  /** Distinct event types, excluding the overflow bucket. */
  readonly eventTypeCount: number;
  /** Anomaly signals, when an anomaly detector is attached to the engine. */
  readonly anomalies?: readonly AggregationSignal[];
}

/**
 * A deviation from a learned baseline: the event type is known, and its volume
 * in this window is far from what the baseline predicts.
 */
export interface DeviationSignal {
  readonly kind: 'spike' | 'drop';
  readonly signature: string;
  readonly template: string;
  /** Standard deviations away from the baseline; negative for a drop. */
  readonly score: number;
  readonly observed: number;
  readonly expected: number;
}

/**
 * First sight of an event type: the type was not in the detector's memory when
 * this window arrived.
 *
 * This is a different question from a deviation, which is why it is a different
 * arm of the union and not a `score` of zero: a novelty has no expectation to
 * deviate from, so it carries a count instead of a sigma.
 */
export interface NoveltySignal {
  readonly kind: 'novelty';
  /** Signature of the heaviest bucket that contributed, for drill-down. */
  readonly signature: string;
  readonly template: string;
  /** Events of this type in the window it first appeared in, summed over groups. */
  readonly observed: number;
  /** Which key the detector remembered: the template, or template plus groups. */
  readonly scope: 'template' | 'signature';
}

/**
 * An actionable signal about an event type.
 *
 * Discriminated on `kind`: `spike` and `drop` carry a `score` in standard
 * deviations, `novelty` carries only a count. A consumer that switches
 * exhaustively is forced to handle the arm it has not thought about, which is
 * the point — the two mechanisms answer different questions and are not
 * interchangeable numbers.
 */
export type AggregationSignal = DeviationSignal | NoveltySignal;

/** Counters describing what the aggregator did. */
export interface AggregationStats {
  /** Events accepted into a window. */
  readonly accepted: number;
  /** Events dropped because their window was already closed. */
  readonly lateDropped: number;
  /** Events merged into an overflow bucket due to cardinality limits. */
  readonly overflowMerged: number;
  /** Windows closed so far, silent ones included. */
  readonly windowsClosed: number;
  /** Silent windows emitted as empty snapshots. */
  readonly emptyWindows: number;
  /** Silent windows omitted because `maxEmptyWindowsPerAdvance` was reached. */
  readonly emptyWindowsSkipped: number;
}

/** Hook that turns window snapshots into anomaly signals. */
export interface AnomalyHook {
  observe(snapshot: AggregationSnapshot): readonly AggregationSignal[];
}
