/**
 * Partitioning behaviour.
 *
 * Partitioning decides what the LLM sees together. Too coarse and one call
 * produces a template that fits nothing; too fine and the batch has no contrast
 * to learn from. These tests pin down the knobs that used to be dead config and
 * the noise policy that used to silently drop rare lines.
 *
 * No mocks: the embedding provider is a real hashing vectoriser.
 */
import { describe, it, expect } from 'vitest';
import { PartitioningEngine, type MissEvent } from '../../src/control/PartitioningEngine.js';
import { HashingEmbeddingProvider } from '../support/referenceProvider.js';

const NOW = 1_700_000_000_000;

function event(message: string): MissEvent {
  return { logMessage: message, tokens: message.split(' '), timestamp: NOW };
}

const MIXED = [
  event('user alice login ok'),
  event('user bob login ok'),
  event('user carol login ok'),
  event('disk sda1 usage high'),
  event('disk sda2 usage high'),
  event('disk sdb1 usage high'),
];

describe('PartitioningEngine', () => {
  it('returns nothing for no input', async () => {
    expect(await new PartitioningEngine().partition([])).toEqual([]);
  });

  it('returns the single event as its own group', async () => {
    const groups = await new PartitioningEngine().partition([event('only one')]);
    expect(groups.length).toBe(1);
    expect(groups[0]!.length).toBe(1);
  });

  it('groups identical structures together with TF-IDF', async () => {
    const groups = await new PartitioningEngine().partition(MIXED);
    expect(groups.length).toBeGreaterThanOrEqual(2);
    expect(groups.flat().length).toBe(MIXED.length);
  });

  it('uses the injected embedding provider', async () => {
    const provider = new HashingEmbeddingProvider();
    const groups = await new PartitioningEngine(provider).partition(MIXED);
    expect(provider.calls).toBeGreaterThan(0);
    expect(groups.flat().length).toBe(MIXED.length);
  });

  it('separates different token-count buckets by default', async () => {
    const provider = new HashingEmbeddingProvider();
    const groups = await new PartitioningEngine(provider, { minPoints: 2 }).partition([
      event('a b c'),
      event('a b c'),
      event('a b c d'),
      event('a b c d'),
    ]);
    // Two token-count buckets, so at least two groups.
    expect(groups.length).toBeGreaterThanOrEqual(2);
  });

  it('can disable token-count bucketing', async () => {
    const provider = new HashingEmbeddingProvider();
    const engine = new PartitioningEngine(provider, {
      minPoints: 2,
      bucketByTokenCount: false,
    });
    const groups = await engine.partition([event('a b c'), event('a b c')]);
    expect(groups.flat().length).toBe(2);
  });

  it('keeps DBSCAN noise as singletons by default', async () => {
    const provider = new HashingEmbeddingProvider();
    const engine = new PartitioningEngine(provider, { minPoints: 3, epsilon: 0.01 });
    const groups = await engine.partition([
      event('alpha unique line'),
      event('beta distinct line'),
      event('gamma separate line'),
    ]);
    // Nothing reaches minPoints, so all three are noise; none may be dropped.
    expect(groups.flat().length).toBe(3);
    expect(groups.length).toBe(3);
  });

  it('can drop noise when configured to', async () => {
    const provider = new HashingEmbeddingProvider();
    const engine = new PartitioningEngine(provider, {
      minPoints: 3,
      epsilon: 0.01,
      keepNoiseAsSingletons: false,
    });
    const groups = await engine.partition([
      event('alpha unique line'),
      event('beta distinct line'),
      event('gamma separate line'),
    ]);
    expect(groups.length).toBe(0);
  });

  it('honours epsilon: a larger radius merges more', async () => {
    const provider = new HashingEmbeddingProvider();
    const events = [
      event('node one reports load 1'),
      event('node two reports load 2'),
      event('node three reports load 3'),
    ];
    const tight = await new PartitioningEngine(provider, {
      epsilon: 0.001,
      minPoints: 2,
    }).partition(events);
    const loose = await new PartitioningEngine(provider, { epsilon: 0.99, minPoints: 2 }).partition(
      events,
    );
    expect(loose.length).toBeLessThan(tight.length);
  });

  it('supports the single method as an ablation baseline', async () => {
    const groups = await new PartitioningEngine(undefined, { method: 'single' }).partition(MIXED);
    expect(groups.length).toBe(1);
    expect(groups[0]!.length).toBe(MIXED.length);
  });

  it('supports hierarchical partitioning', async () => {
    // Single-link unions pairs whose Jaccard similarity >= 1 - epsilon.
    // The two login lines share 3 of 5 tokens (0.6), so epsilon 0.4 joins them
    // while the unrelated line stays alone.
    const engine = new PartitioningEngine(undefined, { method: 'hierarchical', epsilon: 0.4 });
    const groups = await engine.partition([
      event('user alice login ok'),
      event('user bob login ok'),
      event('completely different sentence here'),
    ]);
    expect(groups.flat().length).toBe(3);
    expect(groups.length).toBe(2);
  });

  it('keeps hierarchical grouping stable for identical lines', async () => {
    const engine = new PartitioningEngine(undefined, { method: 'hierarchical', epsilon: 0.5 });
    const groups = await engine.partition([
      event('same words here'),
      event('same words here'),
      event('same words here'),
    ]);
    expect(groups.length).toBe(1);
  });

  it('handles events with empty token lists', async () => {
    const groups = await new PartitioningEngine().partition([
      { logMessage: '', tokens: [], timestamp: NOW },
      { logMessage: '', tokens: [], timestamp: NOW },
    ]);
    expect(groups.flat().length).toBe(2);
  });

  it('passes the configured minPoints through to DBSCAN', async () => {
    const provider = new HashingEmbeddingProvider();
    const events = [event('shared words alpha'), event('shared words beta')];
    const strict = await new PartitioningEngine(provider, {
      epsilon: 0.99,
      minPoints: 5,
      keepNoiseAsSingletons: false,
    }).partition(events);
    const lenient = await new PartitioningEngine(provider, {
      epsilon: 0.99,
      minPoints: 1,
    }).partition(events);

    expect(strict.length).toBe(0);
    expect(lenient.length).toBe(1);
  });
});

describe('PartitioningEngine — small and dense inputs', () => {
  it('returns a single partition for a single event without clustering', async () => {
    const engine = new PartitioningEngine();
    const partitions = await engine.partition([event('only one line here')]);
    expect(partitions).toEqual([[event('only one line here')]]);
  });

  it('expands a real neighbourhood instead of treating every point as noise', async () => {
    const engine = new PartitioningEngine(undefined, { epsilon: 0.5, minPoints: 3 });
    const logs = [
      event('user alice logged in from host a'),
      event('user alice logged in from host a'),
      event('user alice logged in from host a'),
      event('user alice logged in from host a'),
    ];

    const partitions = await engine.partition(logs);
    expect(partitions).toHaveLength(1);
    expect(partitions[0]).toHaveLength(4);
  });

  it('returns no partitions for no events', async () => {
    expect(await new PartitioningEngine().partition([])).toEqual([]);
  });
});
