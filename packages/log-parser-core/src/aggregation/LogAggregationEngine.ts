/**
 * The aggregation front door: classification plus windowed counting.
 *
 * A caller that only wants counting can use {@link TimeWindowAggregator}
 * directly. This engine is for the normal case, where raw lines arrive with no
 * severity and no template yet: it classifies each line (lexically, so no token
 * is spent), derives a template when the caller has none, and then aggregates.
 *
 * Composing with the parser is a one-liner:
 *
 * ```ts
 * const result = pipeline.parse(line);
 * engine.push({ line, template: result.abstractTemplate });
 * ```
 */

import {
  CategoryClassifier,
  type CategoryClassifierOptions,
} from '../classification/CategoryClassifier';
import { SeverityClassifier, type SeverityOptions } from '../classification/SeverityClassifier';
import { deriveTemplate } from './signature';
import { TimeWindowAggregator } from './TimeWindowAggregator';
import type {
  AggregationConfig,
  AggregationEvent,
  AggregationSnapshot,
  AggregationStats,
  AggregationSignal,
  AnomalyHook,
} from './types';

/** One raw event handed to the engine. */
export interface AggregationInput {
  readonly line: string;
  /** Epoch milliseconds. Defaults to the engine clock. */
  readonly timestamp?: number;
  /** Template from a parser. Defaults to a coarse signature derived from `line`. */
  readonly template?: string;
  /** Severity already extracted by an adapter; skips lexical detection for this line. */
  readonly severity?: string;
  /** Category supplied by the caller, including custom ones. */
  readonly category?: string;
  readonly source?: string;
  readonly attributes?: Readonly<Record<string, string>>;
}

/** Engine options. */
export interface LogAggregationEngineOptions {
  readonly aggregation: AggregationConfig;
  readonly severity?: SeverityOptions;
  readonly categories?: CategoryClassifierOptions;
  /** Optional anomaly hook applied to every snapshot the engine returns. */
  readonly anomalyDetector?: AnomalyHook;
  /** Clock used when an input has no timestamp. Defaults to `Date.now`. */
  readonly clock?: () => number;
}

/** Aggregation counters plus classification telemetry. */
export interface LogAggregationStats extends AggregationStats {
  readonly severityCounts: Readonly<Record<string, number>>;
  readonly categoryCounts: Readonly<Record<string, number>>;
}

/** Classification of one line, without aggregating it. */
export interface LineClassification {
  readonly severity: string;
  readonly category: string;
}

/** Classification + aggregation facade. */
export class LogAggregationEngine {
  private readonly aggregator: TimeWindowAggregator;
  private readonly severityClassifier: SeverityClassifier;
  private readonly categoryClassifier: CategoryClassifier;
  private readonly detector: AnomalyHook | undefined;
  private readonly clock: () => number;

  private readonly severityCounts: Record<string, number> = {};
  private readonly categoryCounts: Record<string, number> = {};

  constructor(options: LogAggregationEngineOptions) {
    this.aggregator = new TimeWindowAggregator(options.aggregation);
    this.severityClassifier = new SeverityClassifier(options.severity);
    this.categoryClassifier = new CategoryClassifier(options.categories);
    this.detector = options.anomalyDetector;
    this.clock = options.clock ?? Date.now;
  }

  /** Classify a line without aggregating it. */
  classify(line: string, severityField?: string): LineClassification {
    const severity = this.severityClassifier.classify(line, severityField).severity;
    const category = this.categoryClassifier.classify(line).category;
    return { severity, category };
  }

  /** Aggregate one event, or a batch of them. */
  push(input: AggregationInput | readonly AggregationInput[]): void {
    const items = Array.isArray(input)
      ? (input as readonly AggregationInput[])
      : [input as AggregationInput];
    for (const item of items) this.pushOne(item);
  }

  /** Close windows that are complete at `now`, applying the anomaly hook. */
  advance(now: number = this.clock()): AggregationSnapshot[] {
    return this.aggregator.advance(now).map((snapshot) => this.withSignals(snapshot));
  }

  /** Close every open window, applying the anomaly hook. */
  flush(): AggregationSnapshot[] {
    return this.aggregator.flush().map((snapshot) => this.withSignals(snapshot));
  }

  /** Read open windows without closing them. */
  peek(): AggregationSnapshot[] {
    return this.aggregator.peek();
  }

  get stats(): LogAggregationStats {
    return {
      ...this.aggregator.stats,
      severityCounts: { ...this.severityCounts },
      categoryCounts: { ...this.categoryCounts },
    };
  }

  private pushOne(input: AggregationInput): void {
    const severity = input.severity
      ? (this.severityClassifier.normalize(input.severity) ?? 'unknown')
      : this.severityClassifier.classify(input.line).severity;
    const category = input.category ?? this.categoryClassifier.classify(input.line).category;

    this.severityCounts[severity] = (this.severityCounts[severity] ?? 0) + 1;
    this.categoryCounts[category] = (this.categoryCounts[category] ?? 0) + 1;

    const event: AggregationEvent = {
      line: input.line,
      timestamp: input.timestamp ?? this.clock(),
      template: input.template ?? deriveTemplate(input.line),
      severity,
      category,
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(input.attributes === undefined ? {} : { attributes: input.attributes }),
    };
    this.aggregator.add(event);
  }

  private withSignals(snapshot: AggregationSnapshot): AggregationSnapshot {
    if (!this.detector) return snapshot;
    const anomalies: readonly AggregationSignal[] = this.detector.observe(snapshot);
    return { ...snapshot, anomalies };
  }
}
