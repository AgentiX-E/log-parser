import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CategoryClassifier,
  ConfigAutoTuner,
  GranularityDistance,
  LogAggregationEngine,
  LogParserPipeline,
  SeverityClassifier,
  WeeklyReplay,
} from '../../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');

function read(path: string): string {
  return readFileSync(join(repoRoot, path), 'utf8');
}

describe('documentation examples match the shipped API', () => {
  it('links the license on the master branch in every package README', () => {
    const packagesDir = join(repoRoot, 'packages');
    const readmes = readdirSync(packagesDir)
      .map((name) => `packages/${name}/README.md`)
      .filter((path) => {
        try {
          read(path);
          return true;
        } catch {
          return false;
        }
      });

    expect(readmes.length).toBeGreaterThan(0);
    for (const path of readmes) {
      const body = read(path);
      expect(body, path).toContain('blob/master/LICENSE');
      expect(body, path).not.toContain('blob/main/LICENSE');
    }
  });

  it('documents GranularityDistance with token arrays and a no-arg constructor', () => {
    const body = read('packages/log-parser-core/README.md');
    expect(body).not.toContain('new GranularityDistance({');
    expect(body).toContain('new GranularityDistance()');

    const distance = new GranularityDistance().compute(
      ['Connection', 'refused', 'on', 'port', '<*>'],
      ['Connection', 'refused', 'on', 'port', '5432'],
      { preference: 'balanced' },
    );
    expect(distance).toBe(0.1);
  });

  it('documents ConfigAutoTuner and WeeklyReplay with their real result fields', async () => {
    const body = read('packages/log-parser-core/README.md');
    expect(body).not.toContain('bestPTA');
    expect(body).not.toContain('needsRetuning');
    expect(body).toContain('result.bestPta');
    expect(body).toContain('result.ptaDelta');
    expect(body).toContain('new WeeklyReplay(');

    const logs = [
      'ERROR Connection refused on port 5432',
      'ERROR Connection refused on port 8080',
      'ERROR Connection refused on port 9090',
    ];
    const groundTruth = logs.map((_, index) => ({
      logId: String(index),
      template: 'ERROR Connection refused on port <*>',
      eventId: String(index),
    }));
    const tuner = new ConfigAutoTuner({ logs, groundTruth });
    const tuned = await tuner.tune({ maxIterations: 2 });
    expect(typeof tuned.bestPta).toBe('number');
    expect(tuned).toHaveProperty('bestConfig');

    const replay = new WeeklyReplay(undefined, { maxIterations: 2 });
    const result = await replay.run(logs, groundTruth);
    expect(typeof result.ptaDelta).toBe('number');
    expect(typeof result.changed).toBe('boolean');
    expect(typeof result.date).toBe('string');
  });

  it('keeps the core quick-start comments equal to the pipeline output', () => {
    const body = read('packages/log-parser-core/README.md');
    expect(body).not.toContain('missCount');
    expect(body).toContain('drainMisses');
    expect(body).not.toContain('result.source); // "drain"');

    const pipeline = new LogParserPipeline();
    const first = pipeline.parse('ERROR Connection refused on port 5432');
    expect(first.template).toBe('ERROR Connection refused on port <NUM>');
    expect(first.source).toBe('drain-loose');
    expect(body).toContain(`"${first.template}"`);
  });

  it('keeps the quickstart and classification comments equal to the engine output', () => {
    const quickstart = read('docs/quickstart.md');
    expect(quickstart).not.toContain('snapshot.groups.length');
    expect(quickstart).toContain('snapshot.buckets.length');

    const pipeline = new LogParserPipeline();
    const first = pipeline.parse('2026-12-12 08:31:02 ERROR connection refused on port 5432');
    expect(quickstart).toContain(first.template);

    const engine = new LogAggregationEngine({ aggregation: { windowMs: 60_000 } });
    engine.push({ line: 'GET /health 200', timestamp: 1_700_000_000_000 });
    const [snapshot] = engine.flush();
    expect(snapshot).toBeDefined();
    expect(Array.isArray(snapshot!.buckets)).toBe(true);

    const severity = new SeverityClassifier().classify('{"level":"warn","msg":"retry"}');
    const classification = read('docs/classification-and-aggregation.md');
    expect(classification).toContain(
      `{ severity: '${severity.severity}', source: '${severity.source}', confidence: ${severity.confidence} }`,
    );

    const category = new CategoryClassifier().classify(
      'authentication failed for user root from 10.0.0.7',
    );
    expect(classification).toContain(`confidence: ${category.confidence}`);
  });

  it('documents integration contracts with the shipped session API', () => {
    const body = read('docs/integration-contracts.md');
    expect(body).toContain('createSession()');
    expect(body).toContain('NodeStreamAdapter.fromFile');
    expect(body).toContain('NoveltyDetector');
    expect(body).toContain('pnpm benchmark');

    const pipeline = new LogParserPipeline();
    const first = pipeline.parse('User alice logged in from 10.0.0.1');
    const second = pipeline.parse('User bob logged in from 10.0.0.2');
    const again = pipeline.parse('User alice logged in from 10.0.0.1');
    expect(body).toContain(`'${first.template}' '${first.source}'`);
    expect(body).toContain(`'${second.template}' '${second.source}'`);
    expect(body).toContain(`'${again.template}' '${again.source}'`);
    expect(pipeline.createSession().stats.templateCount).toBe(0);

    expect(read('README.md')).toContain('docs/integration-contracts.md');
    expect(read('docs/README.md')).toContain('integration-contracts.md');
  });
});
