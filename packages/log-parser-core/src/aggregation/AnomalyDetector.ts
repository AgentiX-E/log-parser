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
 */

import type { AggregationSignal, AggregationSnapshot, AnomalyHook } from './types';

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

/** EWMA baseline detector. */
export class BaselineAnomalyDetector implements AnomalyHook {
  private readonly alpha: number;
  private readonly warmupWindows: number;
  private readonly spikeThreshold: number;
  private readonly dropThreshold: number;
  private readonly minCount: number;

  private readonly baselines = new Map<string, Baseline>();

  constructor(options: AnomalyDetectorOptions = {}) {
    this.alpha = options.alpha ?? DEFAULT_ALPHA;
    if (!(this.alpha > 0 && this.alpha <= 1)) {
      throw new RangeError('Anomaly detector alpha must be in (0, 1]');
    }

    this.warmupWindows = options.warmupWindows ?? DEFAULT_WARMUP;
    this.spikeThreshold = options.spikeThreshold ?? DEFAULT_THRESHOLD;
    this.dropThreshold = options.dropThreshold ?? DEFAULT_THRESHOLD;
    this.minCount = options.minCount ?? DEFAULT_MIN_COUNT;

    if (this.warmupWindows < 1) throw new RangeError('Anomaly detector warmupWindows must be >= 1');
    if (this.spikeThreshold <= 0 || this.dropThreshold <= 0) {
      throw new RangeError('Anomaly detector thresholds must be positive');
    }
    if (this.minCount < 0) throw new RangeError('Anomaly detector minCount must be non-negative');
  }

  /** Number of signatures currently tracked. */
  get trackedSignatures(): number {
    return this.baselines.size;
  }

  /**
   * Score a window against the baseline, then fold it into the baseline.
   *
   * Scoring against the *previous* baseline is what makes the comparison
   * meaningful: the current observation must not influence the expectation it is
   * judged against.
   */
  observe(snapshot: AggregationSnapshot): readonly AggregationSignal[] {
    const signals: AggregationSignal[] = [];
    const seen = new Set<string>();

    for (const bucket of snapshot.buckets) {
      seen.add(bucket.signature);
      const baseline = this.baselines.get(bucket.signature);
      const observed = bucket.count;

      if (!baseline) {
        this.baselines.set(bucket.signature, {
          mean: observed,
          variance: 0,
          observations: 1,
          template: bucket.template,
        });
        continue;
      }

      const signal = this.judge(bucket.signature, bucket.template, baseline, observed);
      if (signal) signals.push(signal);
      this.update(baseline, observed);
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

    return signals.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  }

  /** Score one observation, returning a signal only when it is actionable. */
  private judge(
    signature: string,
    template: string,
    baseline: Baseline,
    observed: number,
  ): AggregationSignal | undefined {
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
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
