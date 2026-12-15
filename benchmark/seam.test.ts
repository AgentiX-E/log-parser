/**
 * The seam between what the benchmark measures and what the product ships.
 *
 * Every number this project publishes is a claim about the *product*: "install
 * log-parser, get GA 96.4". That claim is only true while the system the harness
 * calls `engine` is the behaviour of `new LogParserPipeline()` — not a tuned
 * sibling that exists only inside `benchmark/`.
 *
 * `benchmark/systems.ts` enforces this by construction (it spreads
 * `defaultPipelineConfig()` and overrides only the switches an ablation names),
 * but construction is an argument, not a measurement. This file measures it: the
 * same lines through both entry points must produce the same templates, and a
 * hybrid system with no provider must degrade to the deterministic engine rather
 * than to nothing.
 */
import { describe, expect, it } from 'vitest';

import {
  LogParserPipeline,
  defaultPipelineConfig,
  controlPlaneLayers,
  FULL_SWITCHES,
  type BenchmarkSystem,
} from '@agentix-e/log-parser-core';

import { DEFAULT_TUNING } from '@agentix-e/log-parser-core';
import { abstractOf, buildSystems, SWEEPS } from './systems.js';

const LINES = [
  '2026-01-02 03:04:05 INFO [main] com.acme.OrderService - placed order 41 for user alice',
  '2026-01-02 03:04:06 INFO [main] com.acme.OrderService - placed order 42 for user bob',
  '2026-01-02 03:04:07 WARN [worker-3] com.acme.Pool - connection to db-7 refused after 3 retries',
  '2026-01-02 03:04:08 WARN [worker-3] com.acme.Pool - connection to db-8 refused after 5 retries',
  '2026-01-02 03:04:09 ERROR [scheduler] com.acme.Scheduler - task nightly-rollup failed: timeout',
];

const CORPUS = {
  name: 'seam',
  category: 'synthetic',
  // The oracle is unused here: this test compares two entry points to each other,
  // not to an annotation. An empty array is honest about that.
  oracle: [] as readonly string[],
  lines: LINES,
};

/** What the product itself answers, line by line, through its public inference API. */
/** The one system asked for, or a failure: a missing system must not read as a pass. */
function only(ids: readonly string[]): BenchmarkSystem {
  const [system] = buildSystems(ids);
  if (system === undefined) throw new Error(`no system built for ${ids.join(',')}`);
  return system;
}

function productTemplates(): string[] {
  const pipeline = new LogParserPipeline();
  pipeline.parseBatch(CORPUS.lines);
  // Rendering is shared with the harness on purpose: this test isolates the
  // *configuration* the two entry points run, and a second rendering path would
  // turn a configuration mismatch into a formatting mismatch.
  return CORPUS.lines.map((line) => abstractOf(pipeline.match(line) ?? pipeline.parse(line)));
}

describe('the benchmarked engine is the shipped engine', () => {
  it('answers every line exactly as `new LogParserPipeline()` does', async () => {
    const builder = only(['engine']);
    const result = await builder.run(CORPUS);
    expect(result.templates).toEqual(productTemplates());
  });

  it('builds the hybrid control plane from the shipped default configuration', () => {
    // The hybrid row is the product's control plane with a provider attached. If the
    // benchmark built its own copy of these switches, a default change would move the
    // product without moving the measurement (or the reverse) with nothing failing.
    expect(controlPlaneLayers(FULL_SWITCHES)).toEqual(defaultPipelineConfig().controlPlane);
  });

  it('is what a leaderboard row claims: deterministic, and no model', async () => {
    const builder = only(['engine']);
    expect(builder.family).toBe('deterministic');
    expect(builder.model).toBeUndefined();
  });

  it('refuses to build a hybrid system with no provider instead of measuring a degraded one', () => {
    // A paid row that silently ran the deterministic engine would publish a cost
    // of zero beside a hybrid label, which is the one number this project cannot
    // afford to be wrong about.
    expect(() => buildSystems(['engine+llm'])).toThrow(/requires DEEPSEEK_API_KEY/);
  });

  it('builds the minPoints 2 sweep from its own definition', () => {
    // The sweep exists to price DBSCAN's density floor: the default minPoints 3
    // turns most real miss groups into singletons, so the model sees one line at a
    // time. A sweep id that silently fell back to the defaults would publish a
    // second copy of the baseline under a new name.
    const sweep = SWEEPS.find((candidate) => candidate.id === 'engine+llm-minpoints2');
    expect(sweep?.tuning).toEqual({ ...DEFAULT_TUNING, dbscanMinPoints: 2 });
    const provider = {
      modelId: 'test/provider',
      extractTemplate(): Promise<never> {
        return Promise.reject(new Error('not called'));
      },
    };
    const [builder] = buildSystems(['engine+llm-minpoints2'], { provider });
    expect(builder?.id).toBe('engine+llm-minpoints2');
    expect(builder?.family).toBe('hybrid');
  });

  it('refuses a hybrid row whose provider rejected every call', async () => {
    // Production keeps the deterministic template when a call fails, which is the
    // right degradation. A benchmark row with 0 tokens and the engine's score would
    // read as a free hybrid that tied the engine, so the system fails the dataset.
    const failing = {
      modelId: 'failing/model',
      extractTemplate(): Promise<never> {
        return Promise.reject(new Error('model not found'));
      },
    };
    const [system] = buildSystems(['engine+llm'], { provider: failing });
    await expect(system!.run(CORPUS)).rejects.toThrow(/provider call\(s\) failed/);
  });

  it('keeps one template per line, which is the contract a benchmark row scores', async () => {
    const result = await only(['engine']).run(CORPUS);
    expect(result.templates).toHaveLength(CORPUS.lines.length);
  });
});
