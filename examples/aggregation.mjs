/**
 * Aggregation and classification: counts per event type per window, and the
 * window in which nothing happened.
 *
 * Run it:
 *
 *   node examples/aggregation.mjs
 *
 * It is executed by CI on every push, so these snippets cannot drift from the
 * published API — and, more importantly, from the promises the guide makes.
 */
import assert from 'node:assert/strict';
import {
  BaselineAnomalyDetector,
  LogAggregationEngine,
  LogParserPipeline,
  NoveltyDetector,
  SeverityClassifier,
  TimeWindowAggregator,
  composeAnomalyHooks,
  rollupSnapshots,
} from '@agentix-e/log-parser-core';

const MINUTE = 60_000;
const T = 1_700_000_040_000; // divisible by MINUTE, so window boundaries fall on it

// ── 1. A window with no events is still a window ─────────────────────────────
{
  const aggregator = new TimeWindowAggregator({ windowMs: MINUTE });
  aggregator.add({ line: 'GET /health 200', timestamp: T + 5, template: 'GET /<*> <*>' });

  const [busy] = aggregator.advance(T + MINUTE);
  assert.equal(busy.eventCount, 1, 'the window that carried the line');

  const [quiet] = aggregator.advance(T + 2 * MINUTE);
  assert.deepEqual(quiet.buckets, [], 'a silent window carries no buckets');
  assert.equal(quiet.eventCount, 0, 'and no events');
  assert.equal(quiet.windowStart, T + MINUTE, 'but it is still the next window');

  // A caller that only wants traffic can say so.
  const skipping = new TimeWindowAggregator({ windowMs: MINUTE, emptyWindows: 'skip' });
  skipping.add({ line: 'x', timestamp: T + 5, template: 'x' });
  assert.equal(skipping.advance(T + 2 * MINUTE).length, 1, 'skip: busy windows only');
}

// ── 2. Silence is the signal a baseline exists to catch ──────────────────────
{
  const engine = new LogAggregationEngine({
    aggregation: { windowMs: MINUTE },
    anomalyDetector: new BaselineAnomalyDetector({ warmupWindows: 2, minCount: 1 }),
  });

  for (let minute = 0; minute < 4; minute += 1) {
    for (let i = 0; i < 40; i += 1) {
      engine.push({ line: 'GET /health 200', timestamp: T + minute * MINUTE + i });
    }
    engine.advance(T + (minute + 1) * MINUTE);
  }

  // Two whole minutes with no traffic at all: no snapshots would exist in a
  // series that dropped them, so nothing would be reported.
  const tail = engine.advance(T + 6 * MINUTE);
  assert.ok(tail.length > 0, 'the silent minutes are emitted, not omitted');
  const silent = tail.find((snapshot) => snapshot.eventCount === 0);
  assert.ok(silent, 'a window nobody wrote to is still a window');
  assert.deepEqual(silent.buckets, []);

  const drop = tail
    .flatMap((snapshot) => snapshot.anomalies ?? [])
    .find((signal) => signal.kind === 'drop');
  assert.ok(drop, 'a stopped service is reported as a drop');
  assert.ok(drop.template.startsWith('GET /health'), 'the signal names the template');
}

// ── 3. The signal reports a template, never a composite signature ────────────
{
  const aggregator = new TimeWindowAggregator({ windowMs: MINUTE, groupBy: ['service'] });
  const detector = new BaselineAnomalyDetector({ warmupWindows: 1, minCount: 1 });
  const template = 'disk read <*> bytes';

  for (let minute = 0; minute < 3; minute += 1) {
    for (let i = 0; i < 40; i += 1) {
      aggregator.add({
        line: 'disk read 4096 bytes',
        timestamp: T + minute * MINUTE + i,
        template,
        attributes: { service: 'hdfs' },
      });
    }
    for (const snapshot of aggregator.advance(T + (minute + 1) * MINUTE)) {
      detector.observe(snapshot);
    }
  }
  // A window that carries a different event, so the silent one has a window.
  aggregator.add({ line: 'alive', timestamp: T + 3 * MINUTE + 1, template: 'alive <*>' });
  const signals = aggregator
    .advance(T + 4 * MINUTE)
    .flatMap((snapshot) => detector.observe(snapshot));
  const drop = signals.find((signal) => signal.kind === 'drop');
  assert.ok(drop, 'the grouped signature that went silent is reported');
  assert.equal(drop.template, template, 'the template, not template+group');
  assert.ok(!drop.template.includes('\u0000'), 'no invisible separator leaks out');
}

// ── 4. Severity reads the spellings a real framework prints ──────────────────
{
  const classifier = new SeverityClassifier();
  assert.equal(classifier.classify('level=information hello').severity, 'info');
  assert.equal(classifier.classify('2024-01-01 INFORMATION [main] started').severity, 'info');

  // Digits above 7 are ambiguous; say which ecosystem produced them.
  assert.equal(classifier.classify('x', '20').severity, 'debug', 'pino: 20 is debug');
  assert.equal(
    new SeverityClassifier({ numericScale: 'python' }).classify('x', '20').severity,
    'info',
    'python logging: 20 is info',
  );
  assert.equal(classifier.classify('x', '3').severity, 'error', '0-7 is RFC 5424 in both');
}

// ── 5. Rolling windows up keeps the key tied to the period it reports ────────
{
  const aggregator = new TimeWindowAggregator({ windowMs: MINUTE });
  aggregator.add({ line: 'x', timestamp: T + 1, template: 'shared <*>' });
  for (let i = 0; i < 5; i += 1) {
    aggregator.add({ line: 'x', timestamp: T + MINUTE + i, template: 'shared <*>' });
  }
  const rolled = rollupSnapshots(aggregator.flush());
  const [only] = rolled.buckets;
  assert.equal(rolled.windowStart, T, 'the period is reported from its first window');
  assert.ok(
    only.key.startsWith(`${rolled.windowStart}\u0000`),
    'and the key names that period, not the heaviest contributor',
  );
  assert.equal(only.count, 6, 'counts survive the rollup');
}

// ── 6. Parsing composes with counting in one line ────────────────────────────
{
  const pipeline = new LogParserPipeline();
  const engine = new LogAggregationEngine({ aggregation: { windowMs: MINUTE } });
  const lines = [
    '2024-01-01 00:00:01 INFO  GET /health 200',
    '2024-01-01 00:00:02 INFO  GET /health 200',
    '2024-01-01 00:00:03 ERROR GET /users 500',
  ];
  for (const [index, line] of lines.entries()) {
    const parsed = pipeline.parse(line);
    engine.push({
      line,
      timestamp: T + index,
      template: parsed.abstractTemplate,
      severity: parsed.severity ?? undefined,
    });
  }
  const [window] = engine.flush();
  assert.equal(window.eventCount, 3);
  assert.equal(window.buckets.length, 2, 'two event types, not three raw lines');
  assert.equal(engine.stats.severityCounts.info, 2);
  assert.equal(engine.stats.severityCounts.error, 1);
}

// ── 7. A template nobody has written before ──────────────────────────────────
{
  const engine = new LogAggregationEngine({
    aggregation: { windowMs: MINUTE },
    anomalyDetector: composeAnomalyHooks(new NoveltyDetector()),
  });

  for (let i = 0; i < 5; i += 1) {
    engine.push({ line: 'GET /health 200', timestamp: T + i, template: 'GET /<*> <*>' });
  }
  const [first] = engine.advance(T + MINUTE);
  assert.deepEqual(
    first.anomalies.map((signal) => signal.kind),
    ['novelty'],
    'the first window is one first sighting',
  );

  for (let i = 0; i < 5; i += 1) {
    engine.push({ line: 'GET /health 200', timestamp: T + MINUTE + i, template: 'GET /<*> <*>' });
  }
  engine.push({ line: 'POST /refund 500', timestamp: T + MINUTE + 6, template: 'POST /<*> <*>' });
  const [second] = engine.advance(T + 2 * MINUTE);
  assert.deepEqual(
    second.anomalies.map((signal) => signal.template),
    ['POST /<*> <*>'],
    'only the template that is new is news',
  );
  // No sigma: a first sighting has no expectation to deviate from.
  assert.equal(second.anomalies[0].observed, 1, 'and it carries a count instead of a score');
}

// ── 8. The baseline outlives the process ─────────────────────────────────────
{
  const detector = new BaselineAnomalyDetector({ warmupWindows: 2, minCount: 1 });
  const aggregator = new TimeWindowAggregator({ windowMs: MINUTE });

  for (let minute = 0; minute < 3; minute += 1) {
    for (let i = 0; i < 40; i += 1) {
      aggregator.add({
        line: 'GET /health 200',
        timestamp: T + minute * MINUTE + i,
        template: 'GET /<*> <*>',
      });
    }
    for (const snapshot of aggregator.advance(T + (minute + 1) * MINUTE)) {
      detector.observe(snapshot);
    }
  }

  // A restart reads what the previous process knew, so the next quiet minute is
  // still a drop instead of a warm-up that reports nothing.
  const saved = JSON.parse(JSON.stringify(detector.toSnapshot()));
  const restored = BaselineAnomalyDetector.fromSnapshot(saved, {
    warmupWindows: 2,
    minCount: 1,
  });
  assert.equal(restored.trackedSignatures, detector.trackedSignatures);

  aggregator.add({ line: 'still alive', timestamp: T + 3 * MINUTE + 1, template: 'alive' });
  const signals = aggregator
    .advance(T + 4 * MINUTE)
    .flatMap((snapshot) => restored.observe(snapshot));
  assert.ok(
    signals.some((signal) => signal.kind === 'drop'),
    'the restarted detector reports the drop the old one would have reported',
  );
}

console.log('aggregation and classification: every assertion held');
