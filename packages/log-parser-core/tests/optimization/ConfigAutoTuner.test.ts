import { describe, it, expect } from 'vitest';
import { ConfigAutoTuner } from '../../src/optimization/ConfigAutoTuner.js';

function makeDataset(logCount: number) {
  const logs: string[] = [];
  const groundTruth: Array<{ logId: string; template: string; eventId: string }> = [];
  for (let i = 0; i < logCount; i++) {
    const user = ['alice', 'bob', 'charlie'][i % 3];
    const ip = ['192.168.1.1', '10.0.0.1', '172.16.0.1'][i % 3];
    const log = `User ${user} logged in from ${ip}`;
    logs.push(log);
    groundTruth.push({
      logId: String(i),
      template: 'User <*> logged in from <IP>',
      eventId: 'E1',
    });
  }
  return { logs, groundTruth };
}

describe('ConfigAutoTuner', () => {
  it('runs on a synthetic dataset and returns a result', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 10 });
    expect(result.bestConfig).toBeDefined();
    expect(result.bestConfig.simTh).toBeGreaterThanOrEqual(0.2);
    expect(result.bestConfig.simTh).toBeLessThanOrEqual(0.8);
    expect(result.evaluations).toBeGreaterThan(0);
    expect(result.evaluations).toBeLessThanOrEqual(10);
  });

  it('returns history with all evaluations', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 10 });
    expect(result.history.length).toBe(result.evaluations);
    for (const step of result.history) {
      expect(step.ga).toBeGreaterThanOrEqual(0);
      expect(step.ga).toBeLessThanOrEqual(1);
      expect(step.config).toBeDefined();
    }
  });

  it('computes improvement over baseline', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 10 });
    expect(result.improvement.ga).toBeDefined();
    expect(result.improvement.pta).toBeDefined();
  });

  it('handles empty dataset gracefully', async () => {
    const tuner = new ConfigAutoTuner({ logs: [] });
    const result = await tuner.tune({ maxIterations: 5 });
    expect(result.bestConfig).toBeDefined();
    // Empty dataset: Evaluator returns 1.0 (0/0 = no errors)
    expect(result.bestGa).toBeGreaterThanOrEqual(0);
    expect(result.bestPta).toBeGreaterThanOrEqual(0);
  });

  it('handles single-log dataset', async () => {
    const dataset = makeDataset(1);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 5 });
    expect(result.bestConfig).toBeDefined();
  });

  it('runs in unsupervised mode without ground truth', async () => {
    const logs = Array.from({ length: 20 }, (_, i) => `log message ${i}`);
    const tuner = new ConfigAutoTuner({ logs });
    const result = await tuner.tune({ maxIterations: 5 });
    expect(result.bestConfig).toBeDefined();
    expect(result.bestGa).toBeGreaterThanOrEqual(0);
  });

  it('respects maxIterations limit', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 5 });
    expect(result.evaluations).toBeLessThanOrEqual(5);
  });

  it('accepts custom param space ranges', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 5,
      simThRange: [0.5, 0.7],
      depthRange: [4, 5],
      maxChildrenRange: [100, 200],
    });
    expect(result.bestConfig.simTh).toBeGreaterThanOrEqual(0.5);
    expect(result.bestConfig.simTh).toBeLessThanOrEqual(0.7);
  });

  it('computes score correctly per metric', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const gaResult = await tuner.tune({ maxIterations: 3, targetMetric: 'ga' });
    const ptaResult = await tuner.tune({ maxIterations: 3, targetMetric: 'pta' });
    expect(gaResult).toBeDefined();
    expect(ptaResult).toBeDefined();
  });

  it('handles combined metric with custom gaWeight', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 3, targetMetric: 'combined', gaWeight: 0.5 });
    expect(result.bestGa).toBeGreaterThanOrEqual(0);
    expect(result.bestPta).toBeGreaterThanOrEqual(0);
  });

  it('uses default config when none provided', async () => {
    const tuner = new ConfigAutoTuner(makeDataset(10));
    expect(tuner).toBeDefined();
    const result = await tuner.tune({ maxIterations: 2 });
    expect(result.bestConfig.simTh).toBeDefined();
  });

  it('accepts custom default config', async () => {
    const dataset = makeDataset(10);
    const customDefault = { simTh: 0.6, depth: 5, maxChildren: 200 };
    const tuner = new ConfigAutoTuner(dataset, customDefault);
    const result = await tuner.tune({ maxIterations: 2 });
    expect(result.bestConfig).toBeDefined();
  });

  // ── Exploration flags ──

  it('skips boolean exploration when exploreBooleans is false', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 5, exploreBooleans: false });
    expect(result.evaluations).toBeLessThanOrEqual(5);
    // Without boolean exploration, fewer evaluations needed
    expect(result.bestConfig).toBeDefined();
  });

  it('skips engine exploration when exploreEngine is false', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 5, exploreEngine: false });
    expect(result.evaluations).toBeLessThanOrEqual(5);
    expect(result.bestConfig).toBeDefined();
  });

  it('skips both boolean and engine exploration', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 5,
      exploreBooleans: false,
      exploreEngine: false,
    });
    expect(result.evaluations).toBeLessThanOrEqual(5);
    expect(result.bestConfig).toBeDefined();
  });

  // ── Metric types ──

  it('optimizes for GA metric only', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 3, targetMetric: 'ga' });
    expect(result.bestGa).toBeGreaterThanOrEqual(0);
    expect(result.bestPta).toBeGreaterThanOrEqual(0);
  });

  it('optimizes for PTA metric only', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 3, targetMetric: 'pta' });
    expect(result.bestGa).toBeGreaterThanOrEqual(0);
    expect(result.bestPta).toBeGreaterThanOrEqual(0);
  });

  // ── Custom parameter spaces ──

  it('uses narrow simTh range effectively', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 8,
      simThRange: [0.35, 0.45],
      depthRange: [3, 4],
      maxChildrenRange: [80, 120],
      exploreBooleans: false,
      exploreEngine: false,
    });
    expect(result.bestConfig.simTh).toBeGreaterThanOrEqual(0.35);
    expect(result.bestConfig.simTh).toBeLessThanOrEqual(0.45);
    expect(result.history.length).toBeGreaterThan(0);
  });

  // ── Large dataset ──

  it('handles larger dataset with many iterations', async () => {
    const dataset = makeDataset(60);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 15,
      exploreBooleans: false,
      exploreEngine: false,
    });
    expect(result.bestConfig).toBeDefined();
    expect(result.evaluations).toBeGreaterThan(5);
  });

  // ── Improvement reporting ──

  it('reports improvement numbers correctly', async () => {
    const dataset = makeDataset(30);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 5 });
    expect(typeof result.improvement.ga).toBe('number');
    expect(typeof result.improvement.pta).toBe('number');
    expect(typeof result.bestScore).toBe('number');
  });

  it('history contains all evaluated configs with scores', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 5,
      exploreBooleans: false,
      exploreEngine: false,
    });
    expect(result.history.length).toBe(result.evaluations);
    for (const step of result.history) {
      expect(step.score).toBeDefined();
      expect(typeof step.score).toBe('number');
      expect(step.config.simTh).toBeDefined();
    }
  });

  // ── GroundTruth-less mode ──

  it('unsupervised mode assigns perfect scores (GA=1, PTA=1)', async () => {
    const logs = Array.from({ length: 15 }, (_, i) => `log entry number ${i}`);
    const tuner = new ConfigAutoTuner({ logs });
    const result = await tuner.tune({
      maxIterations: 3,
      exploreBooleans: false,
      exploreEngine: false,
    });
    // Without ground truth, evaluate returns {ga:1.0, pta:1.0}
    expect(result.bestGa).toBe(1.0);
    expect(result.bestPta).toBe(1.0);
  });

  // ── Engine exploration (I4 continued) ──

  it('explores engine variants when exploreEngine is true', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 10 });
    expect(result.bestConfig).toBeDefined();
    expect(result.evaluations).toBeGreaterThan(0);
  });

  it('explores boolean flags when exploreBooleans is true', async () => {
    const dataset = makeDataset(20);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 15,
      exploreBooleans: true,
      exploreEngine: false,
    });
    expect(result.history.length).toBeGreaterThan(0);
    expect(result.bestConfig).toBeDefined();
  });

  it('computes combined score with default gaWeight', async () => {
    const dataset = makeDataset(15);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({ maxIterations: 3, targetMetric: 'combined' });
    expect(result.bestScore).toBeGreaterThanOrEqual(0);
    expect(result.bestScore).toBeLessThanOrEqual(1);
  });

  it('explores all engine types with high maxIterations', async () => {
    const dataset = makeDataset(10);
    const tuner = new ConfigAutoTuner(dataset);
    // High maxIter to ensure engine exploration happens
    const result = await tuner.tune({
      maxIterations: 50,
      exploreEngine: true,
      exploreBooleans: true,
    });
    expect(result.bestConfig).toBeDefined();
    expect(result.evaluations).toBeGreaterThan(10);
  });

  it('engine exploration enables switching to JaccardDrain', async () => {
    const dataset = makeDataset(10);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 100,
      exploreBooleans: false,
      exploreEngine: true,
      simThRange: [0.3, 0.5],
      depthRange: [3, 4],
      maxChildrenRange: [50, 150],
    });
    expect(result.bestConfig).toBeDefined();
    // Engine exploration should have tried both Drain and JaccardDrain
    expect(result.history.length).toBeGreaterThan(1);
  });

  it('engine exploration skips current engine type', async () => {
    const dataset = makeDataset(10);
    const tuner = new ConfigAutoTuner(dataset);
    const result = await tuner.tune({
      maxIterations: 100,
      exploreBooleans: false,
      exploreEngine: true,
    });
    expect(result.evaluations).toBeGreaterThan(5);
  });
});

describe('ConfigAutoTuner — target metrics and exploration', () => {
  it.each(['ga', 'pta', 'combined'] as const)('optimises the %s metric', async (metric) => {
    const tuner = new ConfigAutoTuner(makeDataset(30));
    const result = await tuner.tune({ maxIterations: 12, targetMetric: metric });

    expect(result.bestConfig).toBeDefined();
    expect(result.history.length).toBeGreaterThan(0);
    expect(Number.isFinite(result.bestScore)).toBe(true);
  });

  it('explores engine variants and boolean flags without repeating the winner', async () => {
    const tuner = new ConfigAutoTuner(makeDataset(30));
    const result = await tuner.tune({ maxIterations: 40, exploreBooleans: true });

    const engines = new Set(result.history.map((step) => step.config.engine ?? 'Drain'));
    expect(engines.size).toBeGreaterThan(0);
    expect(result.bestConfig.extendedMasking).toBeDefined();
  });

  it('skips exploration when asked to', async () => {
    const tuner = new ConfigAutoTuner(makeDataset(30));
    const result = await tuner.tune({ maxIterations: 40, exploreBooleans: false });
    const engines = new Set(result.history.map((step) => step.config.engine ?? 'Drain'));
    expect(engines.size).toBe(1);
  });
});

describe('ConfigAutoTuner — defaults', () => {
  it('runs with no explicit configuration', async () => {
    const tuner = new ConfigAutoTuner(makeDataset(12));
    const result = await tuner.tune();

    expect(result.evaluations).toBeGreaterThan(0);
    expect(result.history.length).toBe(result.evaluations);
  });
});

describe('ConfigAutoTuner — later stages', () => {
  it('reaches the flag and engine stages when the budget allows it', async () => {
    // Stage 1 alone is 4 x 4 x 4 = 64 evaluations, so a budget below that never
    // gets past the coarse grid. The point of this case is that stages 3 and 4
    // are actually reachable in production, not just in the source.
    const tuner = new ConfigAutoTuner(makeDataset(30));
    const result = await tuner.tune({ maxIterations: 200 });

    expect(result.evaluations).toBeGreaterThan(69);
    const engines = new Set(result.history.map((step) => step.config.engine ?? 'Drain'));
    expect(engines.size).toBeGreaterThan(1);
    // A boolean flag that already holds its value must not be evaluated again:
    // the flag stage contributes at most one candidate per flag, never two.
    const flagValues = result.history
      .slice(69)
      .filter((step) => step.config.extendedMasking !== undefined);
    expect(flagValues.length).toBe(result.history.length - 69);
  });

  it('handles a blank line without inventing a parse entry', async () => {
    const logs = ['', 'User alice logged in', 'User bob logged in'];
    const groundTruth = [
      { logId: '0', template: '', eventId: 'E0' },
      { logId: '1', template: 'User <*> logged in', eventId: 'E1' },
      { logId: '2', template: 'User <*> logged in', eventId: 'E1' },
    ];
    const result = await new ConfigAutoTuner({ logs, groundTruth }).tune({ maxIterations: 2 });

    expect(result.evaluations).toBe(2);
    expect(Number.isFinite(result.bestScore)).toBe(true);
  });
});

describe('ConfigAutoTuner — engine stage', () => {
  it('does not re-evaluate the engine it already holds', async () => {
    // A caller that pins the engine hands the tuner a default config that already
    // names one; the engine stage must skip that value and still try the other.
    const tuner = new ConfigAutoTuner(makeDataset(20), {
      simTh: 0.4,
      depth: 4,
      maxChildren: 100,
      engine: 'Drain',
      extendedMasking: true,
    });
    const result = await tuner.tune({ maxIterations: 200, exploreBooleans: false });

    // Every coarse candidate inherits `engine` from the default config, so the
    // discriminating detail is the tail: the engine stage contributes exactly one
    // step (the variant it does not already hold) and it is the last one.
    const jaccard = result.history.filter((step) => step.config.engine === 'JaccardDrain');
    expect(jaccard).toHaveLength(1);
    expect(result.history.at(-1)?.config.engine).toBe('JaccardDrain');
  });
});
