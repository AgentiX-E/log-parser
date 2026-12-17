/**
 * Baseline anomaly detection over aggregated windows.
 *
 * Counting per event type per window is only half of aggregation; the value
 * appears when the counts are compared against what the system normally does.
 * This detector keeps an exponentially weighted mean and variance per event
 * signature and reports how many standard deviations a window sits from its own
 * baseline — no model, no training data, no tokens, and the same numbers for the
 * same input every time.
 *
 * Caveats are stated rather than hidden: a signature needs a warm-up period
 * before it can be judged, rare signatures are skipped because their variance
 * estimate is meaningless, and the score uses a Poisson-style floor on the
 * standard deviation so that a perfectly flat series can still register a spike.
 *
 * Two properties are part of the design rather than of the implementation:
 *
 * - **Bounded.** A detector that never forgets is a leak with a slow sweep: the
 *   map grows once per distinct signature for the life of the process, and the
 *   "went silent" pass iterates all of it on every window. `maxTrackedSignatures`
 *   caps it and the least recently observed signature is the one dropped — which
 *   is also the one silent longest, so capacity eviction and the silence rule
 *   agree about what "old" means.
 * - **Persistable.** A restarted process has no history and reports nothing for
 *   as long as its warm-up lasts, which is the difference between a demo and a
 *   deployment. {@link BaselineAnomalyDetector.toSnapshot} writes a versioned
 *   body and {@link BaselineAnomalyDetector.fromSnapshot} reads one back.
 */

import {
  DETECTOR_STATE_VERSION,
  readDetector,
  readFiniteNumber,
  readInteger,
  readRecord,
  readRows,
  readString,
  readVersion,
  readWithinBound,
  type BaselineState,
} from './detectorState';
import type { AggregationSignal, AggregationSnapshot, AnomalyHook, DeviationSignal } from './types';

/** Options for {@link BaselineAnomalyDetector}. */
export interface AnomalyDetectorOptions {
  /** EWMA smoothing factor in (0, 1]. Higher forgets faster. Defaults to 0.3. */
  readonly alpha?: number;
  /** Observations a signature needs before it can be judged. Defaults to 5. */
  readonly warmupWindows?: number;
  /** Standard deviations above the baseline that count as a spike. Defaults to 3. */
  readonly spikeThreshold?: number;
  /** Standard deviations below the baseline that count as a drop. Defaults to 3. */
  readonly dropThreshold?: number;
  /** Signatures below this count in both windows are ignored. Defaults to 5. */
  readonly minCount?: number;
  /** Most signatures held at once; the least recently observed is dropped. Defaults to 100,000. */
  readonly maxTrackedSignatures?: number;
}

interface Baseline {
  mean: number;
  variance: number;
  observations: number;
  /**
   * Template of the event type, kept because the signature is not one.
   *
   * With `groupBy` the signature is `template\u0000group`, so a silent signature
   * could only report that composite key while a live bucket reported its
   * template — one field with two meanings, and an invisible separator in the
   * version a consumer is most likely to display.
   */
  template: string;
}

const DEFAULT_ALPHA = 0.3;
const DEFAULT_WARMUP = 5;
const DEFAULT_THRESHOLD = 3;
const DEFAULT_MIN_COUNT = 5;
const DEFAULT_MAX_TRACKED = 100_000;

/** EWMA baseline detector. */
export class BaselineAnomalyDetector implements AnomalyHook {
  private readonly alpha: number;
  private readonly warmupWindows: number;
  private readonly spikeThreshold: number;
  private readonly dropThreshold: number;
  private readonly minCount: number;
  private readonly maxTrackedSignatures: number;

  /** Ordered least recently observed first, which is the eviction order. */
  private readonly baselines = new Map<string, Baseline>();

  /** Windows observed. Not a timestamp: the baseline is a function of history. */
  private windows = 0;
  private evicted = 0;

  constructor(options: AnomalyDetectorOptions = {}) {
    this.alpha = options.alpha ?? DEFAULT_ALPHA;
    if (!(this.alpha > 0 && this.alpha <= 1)) {
      throw new RangeError('Anomaly detector alpha must be in (0, 1]');
    }

    this.warmupWindows = options.warmupWindows ?? DEFAULT_WARMUP;
    this.spikeThreshold = options.spikeThreshold ?? DEFAULT_THRESHOLD;
    this.dropThreshold = options.dropThreshold ?? DEFAULT_THRESHOLD;
    this.minCount = options.minCount ?? DEFAULT_MIN_COUNT;
    this.maxTrackedSignatures = options.maxTrackedSignatures ?? DEFAULT_MAX_TRACKED;

    if (!Number.isInteger(this.warmupWindows) || this.warmupWindows < 1) {
      throw new RangeError('Anomaly detector warmupWindows must be an integer >= 1');
    }
    if (
      !Number.isFinite(this.spikeThreshold) ||
      this.spikeThreshold <= 0 ||
      !Number.isFinite(this.dropThreshold) ||
      this.dropThreshold <= 0
    ) {
      throw new RangeError('Anomaly detector thresholds must be positive finite numbers');
    }
    if (!Number.isInteger(this.minCount) || this.minCount < 0) {
      throw new RangeError('Anomaly detector minCount must be a non-negative integer');
    }
    if (!Number.isInteger(this.maxTrackedSignatures) || this.maxTrackedSignatures < 1) {
      throw new RangeError('Anomaly detector maxTrackedSignatures must be an integer >= 1');
    }
  }

  /** Number of signatures currently tracked. */
  get trackedSignatures(): number {
    return this.baselines.size;
  }

  get stats(): { readonly tracked: number; readonly evicted: number } {
    return { tracked: this.baselines.size, evicted: this.evicted };
  }

  /**
   * Score a window against the baseline, then fold it into the baseline.
   *
   * Scoring against the *previous* baseline is what makes the comparison
   * meaningful: the current observation must not influence the expectation it is
   * judged against.
   */
  observe(snapshot: AggregationSnapshot): readonly AggregationSignal[] {
    const signals: DeviationSignal[] = [];
    const seen = new Set<string>();
    // A signature seen for the first time is admitted *after* the window has
    // been read, so that a signature observed in this window is never the one
    // evicted to make room for another. Admission is the only place that can
    // overflow the map, and by then every live signature is at the back of it.
    const firstSightings: { signature: string; template: string; observed: number }[] = [];

    this.windows += 1;

    for (const bucket of snapshot.buckets) {
      seen.add(bucket.signature);
      const baseline = this.baselines.get(bucket.signature);
      const observed = bucket.count;

      if (!baseline) {
        firstSightings.push({
          signature: bucket.signature,
          template: bucket.template,
          observed,
        });
        continue;
      }

      const signal = this.judge(bucket.signature, bucket.template, baseline, observed);
      if (signal) signals.push(signal);
      this.update(baseline, observed);
      this.touch(bucket.signature, baseline);
    }

    // A signature that stops appearing never yields a bucket, so a "went silent"
    // regression could not be reported by the loop above. Tracked signatures are
    // therefore scored as an observation of zero.
    for (const [signature, baseline] of this.baselines) {
      if (seen.has(signature)) continue;
      const signal = this.judge(signature, baseline.template, baseline, 0);
      if (signal) signals.push(signal);
      this.update(baseline, 0);
    }

    for (const entry of firstSightings) this.admit(entry);

    return signals.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  }

  /** Serialize the learned baselines, so a restart keeps its history. */
  toSnapshot(): BaselineState {
    return {
      version: DETECTOR_STATE_VERSION,
      detector: 'baseline',
      windowsObserved: this.windows,
      baselines: [...this.baselines].map(([signature, baseline]) => ({
        signature,
        template: baseline.template,
        mean: baseline.mean,
        variance: baseline.variance,
        observations: baseline.observations,
      })),
    };
  }

  /** Rebuild a detector from {@link toSnapshot}, refusing a body it cannot trust. */
  static fromSnapshot(
    state: unknown,
    options: AnomalyDetectorOptions = {},
  ): BaselineAnomalyDetector {
    const record = readRecord(state, 'baseline snapshot');
    readVersion(record);
    readDetector(record, 'baseline');

    const windowsObserved = readInteger(record['windowsObserved'], 'windowsObserved', 0);

    const detector = new BaselineAnomalyDetector(options);
    const rows = readRows(record['baselines'], 'baselines');
    readWithinBound(
      rows.length,
      detector.maxTrackedSignatures,
      'maxTrackedSignatures',
      'baselines',
    );

    for (const [index, row] of rows.entries()) {
      const signature = readString(row['signature'], `baselines[${index}].signature`);
      const template = readString(row['template'], `baselines[${index}].template`);
      const mean = readFiniteNumber(row['mean'], `baselines[${index}].mean`);
      const variance = readFiniteNumber(row['variance'], `baselines[${index}].variance`);
      const observations = readInteger(row['observations'], `baselines[${index}].observations`, 1);

      if (mean < 0) {
        throw new RangeError(`baselines[${index}].mean must not be negative`);
      }
      if (variance < 0) {
        throw new RangeError(`baselines[${index}].variance must not be negative`);
      }
      if (detector.baselines.has(signature)) {
        throw new TypeError(`duplicate signature ${JSON.stringify(signature)} in baselines`);
      }

      detector.baselines.set(signature, { mean, variance, observations, template });
    }

    detector.windows = windowsObserved;
    return detector;
  }

  /** Score one observation, returning a signal only when it is actionable. */
  private judge(
    signature: string,
    template: string,
    baseline: Baseline,
    observed: number,
  ): DeviationSignal | undefined {
    if (baseline.observations < this.warmupWindows) return undefined;

    const expected = baseline.mean;
    const deviation = Math.sqrt(Math.max(baseline.variance, expected, 1));
    const score = (observed - expected) / deviation;

    if (observed >= this.minCount && score >= this.spikeThreshold) {
      return {
        signature,
        template,
        score: round2(score),
        observed,
        expected: round2(expected),
        kind: 'spike',
      };
    }
    if (expected >= this.minCount && score <= -this.dropThreshold) {
      return {
        signature,
        template,
        score: round2(score),
        observed,
        expected: round2(expected),
        kind: 'drop',
      };
    }
    return undefined;
  }

  private update(baseline: Baseline, observed: number): void {
    const delta = observed - baseline.mean;
    baseline.mean += this.alpha * delta;
    baseline.variance = (1 - this.alpha) * (baseline.variance + this.alpha * delta * delta);
    baseline.observations += 1;
  }

  private admit(entry: { signature: string; template: string; observed: number }): void {
    // `Map` keeps insertion order and `touch` re-inserts on every sighting, so
    // the first key is the least recently observed signature — which is also the
    // one silent longest, so capacity eviction and the silence rule agree about
    // what "old" means.
    if (this.baselines.size >= this.maxTrackedSignatures) {
      for (const signature of this.baselines.keys()) {
        this.baselines.delete(signature);
        this.evicted += 1;
        break;
      }
    }
    this.baselines.set(entry.signature, {
      mean: entry.observed,
      variance: 0,
      observations: 1,
      template: entry.template,
    });
  }

  /** Move a signature to the back: `Map` keeps insertion order, so this is the LRU order. */
  private touch(signature: string, baseline: Baseline): void {
    this.baselines.delete(signature);
    this.baselines.set(signature, baseline);
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
