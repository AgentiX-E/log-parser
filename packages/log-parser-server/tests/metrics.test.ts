import { describe, expect, it } from 'vitest';

import { PROMETHEUS_CONTENT_TYPE, renderPrometheusMetrics } from '../src/metrics.js';

const SNAPSHOT = {
  totalProcessed: 120,
  drainHits: 100,
  drainMisses: 20,
  cacheHits: 7,
  llmCalls: 0,
  llmTokensConsumed: 0,
  templateCount: 4,
  cacheHitRate: 0.058333333,
  tokensPerThousandLines: 0,
};

describe('renderPrometheusMetrics', () => {
  it('writes a HELP and a TYPE line before every sample', () => {
    const text = renderPrometheusMetrics(SNAPSHOT);
    const samples = text.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    for (const sample of samples) {
      const name = sample.split(' ')[0]!;
      expect(text).toContain(`# HELP ${name} `);
      expect(text).toContain(`# TYPE ${name} `);
    }
  });

  it('ends every counter in _total, as the naming rules require', () => {
    const text = renderPrometheusMetrics(SNAPSHOT);
    const counters = [...text.matchAll(/# TYPE (\S+) counter/g)].map((match) => match[1]!);
    expect(counters.length).toBeGreaterThan(0);
    for (const name of counters) expect(name.endsWith('_total')).toBe(true);
  });

  it('writes values, not JSON', () => {
    const text = renderPrometheusMetrics(SNAPSHOT);
    expect(text).toContain('log_parser_logs_total 120\n');
    expect(text).toContain('log_parser_templates 4\n');
    expect(text).not.toContain('{');
  });

  it('ends with a newline, because a scrape is line-oriented', () => {
    expect(renderPrometheusMetrics(SNAPSHOT).endsWith('\n')).toBe(true);
  });

  it('omits a value it cannot represent instead of writing NaN', () => {
    const text = renderPrometheusMetrics({ ...SNAPSHOT, cacheHitRate: Number.NaN });
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('log_parser_cache_hit_rate');
  });

  it('keeps a genuine zero, which is different from a missing value', () => {
    const text = renderPrometheusMetrics({ ...SNAPSHOT, llmCalls: 0 });
    expect(text).toContain('log_parser_llm_calls_total 0\n');
  });

  it('answers an empty body when it has nothing finite to say', () => {
    // Every metric unrepresentable: an empty document, not a document full of
    // `# TYPE` headers with no samples under them.
    const everything = Object.fromEntries(
      Object.keys(SNAPSHOT).map((key) => [key, Number.NaN]),
    ) as unknown as typeof SNAPSHOT;
    expect(renderPrometheusMetrics(everything)).toBe('');
  });

  it('names the content type the exposition format requires', () => {
    expect(PROMETHEUS_CONTENT_TYPE).toContain('text/plain');
    expect(PROMETHEUS_CONTENT_TYPE).toContain('version=0.0.4');
  });
});
