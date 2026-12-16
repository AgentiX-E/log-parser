/**
 * Shapes shared by the benchmark harness.
 *
 * The harness is deliberately provider-agnostic: a *system* is anything that
 * turns log lines into templates, so a pure-Drain baseline, our own engine and a
 * third-party parser plugin can all be ranked in the same table without the
 * runner knowing which is which.
 */

import type { TemplateMetrics } from '../evaluation/templateMetrics.js';
import type { CostBreakdown } from './cost.js';

/**
 * How a system produces templates.
 *
 * - `deterministic` — no model call, no network (Drain, Drain3, …).
 * - `llm` — every template comes from a model.
 * - `hybrid` — deterministic first pass, model only on misses.
 */
export type SystemFamily = 'deterministic' | 'llm' | 'hybrid';

/** One benchmark dataset: raw lines plus the oracle template of each line. */
export interface BenchmarkCorpus {
  /** Dataset name, e.g. `HDFS`. */
  readonly name: string;
  /** Loghub category, used for per-category averages. */
  readonly category: string;
  /** Message bodies in log order. */
  readonly lines: readonly string[];
  /** Oracle template per line, aligned with {@link lines}. */
  readonly oracle: readonly string[];
}

/** Usage reported by a system for one dataset. */
export interface RunUsage {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly llmCalls?: number;
  /**
   * Exact USD already priced per model by a ledger, for a run that spends on
   * more than one model. Single-model systems omit it and are priced from `model`.
   */
  readonly exactUsd?: number;
}

/** What a system returns for one dataset. */
export interface ParseRunResult {
  /**
   * Abstract (`<*>`) template per input line, in input order.
   *
   * Systems must abstract placeholders themselves: the oracle format keeps a
   * single wildcard per variable, and a typed template compared verbatim would
   * be scored wrong.
   */
  readonly templates: readonly string[];
  readonly usage?: RunUsage;
}

/** A system under test. */
export interface BenchmarkSystem {
  /** Stable identifier used in tables and JSON keys. */
  readonly id: string;
  /** Human-readable label. */
  readonly label: string;
  readonly family: SystemFamily;
  /** Model identifier, when the system calls one. */
  readonly model?: string;
  /** Parse a whole dataset. Must return exactly one template per input line. */
  run(dataset: BenchmarkCorpus): ParseRunResult | Promise<ParseRunResult>;
}

/** Metrics and cost for one system on one dataset. */
export interface DatasetResult {
  readonly dataset: string;
  readonly category: string;
  readonly metrics: TemplateMetrics;
  readonly cost: CostBreakdown;
  readonly elapsedMs: number;
}

/** Aggregated result for one system across every dataset it completed. */
export interface SystemResult {
  readonly system: string;
  readonly label: string;
  readonly family: SystemFamily;
  readonly model?: string;
  /** Macro average over the datasets that completed, matching the literature. */
  readonly macro: TemplateMetrics;
  /** Cost summed over the datasets that completed. */
  readonly cost: CostBreakdown;
  readonly elapsedMs: number;
  readonly datasets: readonly DatasetResult[];
  /** Datasets that threw or returned a misaligned result, with the reason. */
  readonly failures: readonly DatasetFailure[];
}

/** A dataset a system could not complete. */
export interface DatasetFailure {
  readonly dataset: string;
  readonly reason: string;
}
