/**
 * End-to-end parsing quality test on a real Loghub-2k excerpt.
 *
 * The fixture is 50 lines sampled from Loghub-2k Zookeeper — the first 20 lines
 * in file order (representative traffic) plus rare and mid-frequency templates,
 * so the test exercises both the hot path and the long tail. Templates come from
 * the official `_structured.csv`, so the oracle is not self-generated.
 *
 * The previous version of this file built its ground truth from the pipeline's
 * own cluster ids and asserted `GA >= 0.5`; it could not fail for the right
 * reason and would have passed with a parser that returned one template for
 * everything. These assertions compare against the published oracle instead.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { Evaluator } from '../../src/evaluation/Evaluator.js';
import { computeTemplateMetrics } from '../../src/evaluation/templateMetrics.js';
import { toAbstractTemplate } from '../../src/templating/TemplateCanonicalizer.js';
import type { ParsedLogEntry, GroundTruthEntry } from '../../src/evaluation/Evaluator.js';

interface Fixture {
  readonly source: string;
  readonly lines: ReadonlyArray<{ readonly content: string; readonly template: string }>;
}

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/zookeeper-sample.json'), 'utf-8'),
) as Fixture;

describe('Loghub-2k Zookeeper excerpt (drain-only)', () => {
  const pipeline = new LogParserPipeline();
  const parsed: ParsedLogEntry[] = [];
  const groundTruth: GroundTruthEntry[] = [];

  fixture.lines.forEach((line, index) => {
    const result = pipeline.parse(line.content);
    parsed.push({ logId: String(index), template: result.abstractTemplate ?? result.template });
    groundTruth.push({ logId: String(index), template: line.template });
  });

  const report = new Evaluator().evaluate(parsed, groundTruth);

  it('uses a fixture with a real oracle', () => {
    expect(fixture.source).toContain('Loghub');
    expect(fixture.lines.length).toBeGreaterThanOrEqual(40);
    expect(new Set(fixture.lines.map((l) => l.template)).size).toBeGreaterThanOrEqual(15);
  });

  it('groups at least 80% of lines correctly', () => {
    // Drain's strength on Zookeeper is grouping; anything below 0.8 means the
    // masking/tokenisation pipeline is actively harming it.
    expect(report.ga).toBeGreaterThanOrEqual(0.8);
  });

  it('produces templates that are mostly exact', () => {
    // PA on a 50-line slice is dominated by rare templates, so the bar is lower
    // than the 2k average but must still be clearly better than random.
    expect(report.pa).toBeGreaterThanOrEqual(0.5);
  });

  it('never reports metrics outside [0, 1]', () => {
    for (const value of [report.ga, report.pa, report.fga, report.pta, report.rta, report.fta]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('keeps the learned template count within 3x the oracle template count', () => {
    // Template explosion is the failure mode that destroys aggregation
    // dashboards even when GA looks fine.
    const oracleTemplates = new Set(fixture.lines.map((l) => l.template)).size;
    expect(pipeline.stats.templateCount).toBeLessThanOrEqual(oracleTemplates * 3);
  });

  it('reports zero LLM usage without a provider', () => {
    const stats = pipeline.stats;
    expect(stats.llmCalls).toBe(0);
    expect(stats.llmTokensConsumed).toBe(0);
    expect(stats.tokensPerThousandLines).toBe(0);
    // Zero calls means a known cost of zero, not an unknown cost.
    expect(stats.costPerThousandLinesUsd).toBe(0);
  });

  it('abstracts typed placeholders before scoring', () => {
    // Ties the scoring contract to the canonicalizer: every parsed template used
    // for evaluation must be placeholder-agnostic.
    for (const entry of parsed) {
      expect(entry.template).not.toMatch(/<(?!\*)[A-Z]+>/);
    }
    expect(toAbstractTemplate('User <*> from <IP>')).toBe('User <*> from <*>');
  });
});

describe('metric plumbing', () => {
  it('scores a perfect reproduction at 1.0 across the board', () => {
    const templates = fixture.lines.map((l) => l.template);
    const metrics = computeTemplateMetrics(templates, templates);
    expect(metrics.ga).toBe(1);
    expect(metrics.pa).toBe(1);
    expect(metrics.fta).toBe(1);
  });

  it('scores an all-lines-one-template parser at zero grouping', () => {
    const templates = fixture.lines.map((l) => l.template);
    const metrics = computeTemplateMetrics(
      templates,
      fixture.lines.map(() => '<*>'),
    );
    expect(metrics.ga).toBe(0);
    expect(metrics.fta).toBe(0);
  });
});
