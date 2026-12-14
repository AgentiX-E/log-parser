/**
 * Prometheus exposition of the pipeline's counters.
 *
 * `/api/v1/metrics` returns JSON, which is the right shape for a dashboard that
 * already speaks JSON and the wrong shape for a scrape: Prometheus reads the
 * text exposition format, so a JSON body is a parse error on the collector side
 * rather than a metric. Both are offered, because a caller that already consumes
 * the JSON should not have to change, and a caller that runs Prometheus should
 * not have to write an exporter.
 *
 * The format is deliberately hand-written: it is six lines per metric, and a
 * client library would add a dependency and a global registry to a process that
 * owns neither.
 */

/** The subset of pipeline statistics that is meaningful as a scrape. */
export interface MetricsSnapshot {
  readonly totalProcessed: number;
  readonly drainHits: number;
  readonly drainMisses: number;
  readonly cacheHits: number;
  readonly llmCalls: number;
  readonly llmTokensConsumed: number;
  readonly templateCount: number;
  readonly cacheHitRate: number;
  readonly tokensPerThousandLines: number;
}

interface MetricSpec {
  /** Prometheus name. Counters end in `_total`, as the naming rules require. */
  readonly name: string;
  readonly type: 'counter' | 'gauge';
  readonly help: string;
  readonly value: (snapshot: MetricsSnapshot) => number;
}

const METRICS: readonly MetricSpec[] = [
  {
    name: 'log_parser_logs_total',
    type: 'counter',
    help: 'Log lines parsed since the process started.',
    value: (s) => s.totalProcessed,
  },
  {
    name: 'log_parser_drain_hits_total',
    type: 'counter',
    help: 'Lines admitted by a Drain cluster.',
    value: (s) => s.drainHits,
  },
  {
    name: 'log_parser_drain_misses_total',
    type: 'counter',
    help: 'Lines that reached no Drain cluster.',
    value: (s) => s.drainMisses,
  },
  {
    name: 'log_parser_cache_hits_total',
    type: 'counter',
    help: 'Lines answered from the template cache.',
    value: (s) => s.cacheHits,
  },
  {
    name: 'log_parser_llm_calls_total',
    type: 'counter',
    help: 'Model calls made. Zero for a deterministic pipeline.',
    value: (s) => s.llmCalls,
  },
  {
    name: 'log_parser_llm_tokens_total',
    type: 'counter',
    help: 'Model tokens consumed. Zero for a deterministic pipeline.',
    value: (s) => s.llmTokensConsumed,
  },
  {
    name: 'log_parser_templates',
    type: 'gauge',
    help: 'Templates currently held in memory.',
    value: (s) => s.templateCount,
  },
  {
    name: 'log_parser_cache_hit_rate',
    type: 'gauge',
    help: 'Share of lines answered from cache, in the range 0..1.',
    value: (s) => s.cacheHitRate,
  },
  {
    name: 'log_parser_tokens_per_thousand_lines',
    type: 'gauge',
    help: 'Model tokens consumed per 1,000 lines parsed.',
    value: (s) => s.tokensPerThousandLines,
  },
];

/**
 * Render the statistics as Prometheus text exposition format.
 *
 * A value that is not finite is omitted rather than written as `NaN`: the format
 * does allow `NaN`, but a scrape that silently stores it is harder to notice than
 * one that is missing, and a missing metric is what Prometheus already means by
 * "this process did not report that".
 */
export function renderPrometheusMetrics(snapshot: MetricsSnapshot): string {
  const lines: string[] = [];
  for (const metric of METRICS) {
    const value = metric.value(snapshot);
    if (!Number.isFinite(value)) continue;
    lines.push(`# HELP ${metric.name} ${metric.help}`);
    lines.push(`# TYPE ${metric.name} ${metric.type}`);
    lines.push(`${metric.name} ${value}`);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** Content type the exposition format requires. */
export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
