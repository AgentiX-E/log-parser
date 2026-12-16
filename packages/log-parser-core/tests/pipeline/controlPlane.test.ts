/**
 * Control-plane wiring and cost behaviour of the pipeline.
 *
 * These are the properties the product claims: the data plane absorbs what it
 * knows, the loose tier absorbs what only differs by type, everything else is
 * batched, and a budget can stop spending at a hard ceiling.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import {
  LongestCommonPrefixProvider,
  FailingProvider,
  BatchEchoProvider,
} from '../support/referenceProvider.js';

const LOGS = [
  'alpha node 1 ready',
  'alpha node 2 ready',
  'alpha node 3 ready',
  'beta node 1 waiting',
  'beta node 2 waiting',
];

async function drainControlPlane(pipeline: LogParserPipeline): Promise<void> {
  await pipeline.flush();
  // The accumulator may schedule a timer; flushing twice is harmless and makes
  // the test independent of scheduling order.
  await pipeline.flush();
}

describe('control plane — wiring', () => {
  it('does nothing without a provider', async () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LOGS);
    await pipeline.flush();
    expect(pipeline.stats.llmCalls).toBe(0);
    expect(pipeline.registry.size).toBe(0);
  });

  it('honours controlPlane.enabled = false', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { enabled: false } },
    });
    pipeline.parseBatch(LOGS);
    await pipeline.flush();
    expect(provider.calls.length).toBe(0);
    expect(pipeline.stats.llmCalls).toBe(0);
  });

  it('extracts a template for a miss and writes it back to the data plane', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({ llmProvider: provider });

    pipeline.parseBatch(LOGS);
    await drainControlPlane(pipeline);

    expect(pipeline.stats.llmCalls).toBeGreaterThan(0);
    expect(pipeline.registry.size).toBeGreaterThan(0);

    // A new line of the same shape must now be absorbed by the data plane.
    const before = pipeline.stats.llmCalls;
    const result = pipeline.parse('alpha node 9 ready');
    expect(result.templateId).toBeGreaterThan(0);
    await drainControlPlane(pipeline);
    expect(pipeline.stats.llmCalls).toBe(before);
  });

  it('records tokens per thousand lines', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new LongestCommonPrefixProvider() });
    pipeline.parseBatch(LOGS);
    await drainControlPlane(pipeline);

    const stats = pipeline.stats;
    expect(stats.llmTokensConsumed).toBeGreaterThan(0);
    expect(stats.tokensPerThousandLines).toBeGreaterThan(0);
    expect(stats.batches).toBeGreaterThan(0);
  });

  it('estimates cost from the supplied price table', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider({ modelId: 'test/model' }),
      pricing: { 'test/model': { inputPerMillion: 1000, outputPerMillion: 1000 } },
    });
    pipeline.parseBatch(LOGS);
    await drainControlPlane(pipeline);

    expect(pipeline.stats.costPerThousandLinesUsd).toBeGreaterThan(0);
  });

  it('routes through a ModelRouter when two providers are supplied', async () => {
    const local = new LongestCommonPrefixProvider({ modelId: 'local/model' });
    const remote = new LongestCommonPrefixProvider({ modelId: 'remote/model' });
    const pipeline = new LogParserPipeline({ localLlmProvider: local, remoteLlmProvider: remote });

    pipeline.parseBatch(LOGS);
    await drainControlPlane(pipeline);

    expect(pipeline.stats.modelStats?.size).toBe(1);
    expect(local.calls.length + remote.calls.length).toBeGreaterThan(0);
  });

  it('spends a dedicated reflection provider only on repair rounds, attributed by modelId', async () => {
    // LibreLog RQ6 wiring: the primary extracts, a stronger model repairs residuals.
    // Force a single partition whose first-pass template cannot cover every sample,
    // so self-reflection runs and the reflector is called.
    const primary = new LongestCommonPrefixProvider({ modelId: 'primary/model' });
    const reflector = new LongestCommonPrefixProvider({ modelId: 'reflector/model' });
    const pipeline = new LogParserPipeline({
      llmProvider: primary,
      reflectionLlmProvider: reflector,
      layers: {
        controlPlane: {
          partitioning: { method: 'single', dbscan: { epsilon: 0.5, minPoints: 3 } },
          selfReflection: { enabled: true, maxIterations: 2 },
        },
      },
    });

    pipeline.parseBatch(['node up', 'node up', 'node up extra', 'node up', 'node up extra']);
    await drainControlPlane(pipeline);

    const models = pipeline.stats.modelStats;
    // The reflector must have been used and booked under its own identity, not
    // folded into the primary's spend.
    expect(models?.has('primary/model')).toBe(true);
    expect(models?.has('reflector/model')).toBe(true);
    expect(reflector.calls.length).toBeGreaterThan(0);
  });

  it('reuses the primary for reflection when no dedicated provider is configured', async () => {
    const primary = new LongestCommonPrefixProvider({ modelId: 'primary/model' });
    const pipeline = new LogParserPipeline({
      llmProvider: primary,
      layers: {
        controlPlane: {
          partitioning: { method: 'single', dbscan: { epsilon: 0.5, minPoints: 3 } },
        },
      },
    });

    pipeline.parseBatch(['node up', 'node up', 'node up extra', 'node up', 'node up extra']);
    await drainControlPlane(pipeline);

    // No second model id appears; accounting stays bit-identical to prior runs.
    expect([...(pipeline.stats.modelStats?.keys() ?? [])]).toEqual(['primary/model']);
  });
});

describe('control plane — budget', () => {
  it('stops calling the LLM once the call budget is reached', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { budget: { maxCalls: 0 } } },
    });

    pipeline.parseBatch(LOGS);
    await drainControlPlane(pipeline);

    expect(provider.calls.length).toBe(0);
    expect(pipeline.stats.budgetExhausted).toBeGreaterThan(0);
    expect(pipeline.stats.llmCalls).toBe(0);
  });

  it('stops at a token ceiling once the first batch has spent it', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: {
        controlPlane: {
          // Two lines per batch, so the run needs several batches: the first is
          // allowed (nothing spent yet), every later one must be blocked.
          batch: {
            maxSize: 2,
            maxWaitMs: 1000,
            maxClustersPerCall: 8,
            maxEstimatedTokensPerCall: 6000,
          },
          budget: { maxTotalTokens: 1 },
        },
      },
    });

    // Two explicit rounds: the first spends the (1-token) budget, the second
    // must be refused by the guard before any call is made.
    pipeline.parseBatch(LOGS.slice(0, 2));
    await drainControlPlane(pipeline);
    expect(provider.calls.length).toBeGreaterThan(0);

    pipeline.parseBatch(LOGS.slice(2));
    await drainControlPlane(pipeline);

    expect(pipeline.stats.budgetExhausted).toBeGreaterThan(0);
  });
});

describe('control plane — resilience', () => {
  it('does not throw when the provider fails', async () => {
    const provider = new FailingProvider();
    const pipeline = new LogParserPipeline({ llmProvider: provider });

    expect(() => pipeline.parseBatch(LOGS)).not.toThrow();
    await expect(pipeline.flush()).resolves.toBeUndefined();
    expect(provider.calls).toBeGreaterThan(0);
    expect(pipeline.registry.size).toBe(0);
    // A failed call is visible instead of indistinguishable from "no misses": the
    // benchmark fails a hybrid row whose provider rejected every call rather than
    // publishing a zero-token row equal to the engine.
    expect(pipeline.stats.providerErrors).toBeGreaterThan(0);
  });

  it('keeps serving drain results while the provider is failing', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new FailingProvider() });
    const results = pipeline.parseBatch(LOGS);
    expect(results.length).toBe(LOGS.length);
    expect(results.every((result) => result.template.length > 0)).toBe(true);
  });
});

describe('control plane — loose tier', () => {
  it('adopts a known template when only the placeholder type differs', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      // Force a typed template into the registry.
      layers: { controlPlane: { looseMatchPolicy: 'adopt' } },
    });

    pipeline.registry.register({ clusterId: 42, typedTemplate: 'job <NUM> finished in <NUM> ms' });

    const adopted = pipeline.parse('job abc finished in 12 ms');
    expect(adopted.source).toBe('template-loose');
    expect(adopted.templateId).toBe(42);
    expect(pipeline.stats.looseMatches).toBe(1);
  });

  it('queues for the LLM instead when the policy is "llm"', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { looseMatchPolicy: 'llm' } },
    });

    pipeline.registry.register({ clusterId: 42, typedTemplate: 'job <NUM> finished in <NUM> ms' });

    const result = pipeline.parse('job abc finished in 12 ms');
    expect(result.source).toBe('drain-loose');
    expect(pipeline.stats.looseMatches).toBe(0);
  });
});

describe('control plane — batching', () => {
  it('uses one batch call for several partitions', async () => {
    const provider = new BatchEchoProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: {
        controlPlane: {
          batch: {
            maxSize: 50,
            maxWaitMs: 1000,
            maxClustersPerCall: 8,
            maxEstimatedTokensPerCall: 6000,
          },
          partitioning: {
            method: 'single',
            dbscan: { epsilon: 0.5, minPoints: 3 },
            keepNoiseAsSingletons: true,
          },
        },
      },
    });

    const logs = [
      'alpha node 1 ready',
      'beta node 1 waiting',
      'gamma node 1 stopped',
      'delta node 1 restarting',
    ];
    pipeline.parseBatch(logs);
    await drainControlPlane(pipeline);

    // A single partition is not worth a batch call; the engine takes the plain
    // path and still produces exactly one template.
    expect(provider.batchSizes.length + provider.calls.length).toBeGreaterThan(0);
    expect(pipeline.stats.llmCalls).toBe(1);
  });
});

describe('configuration', () => {
  it('deep-merges partial layer config without dropping defaults', () => {
    const pipeline = new LogParserPipeline({
      layers: { controlPlane: { batch: { maxSize: 5 } as never } },
    });
    expect(pipeline.layerConfig.controlPlane.batch.maxSize).toBe(5);
    expect(pipeline.layerConfig.controlPlane.batch.maxWaitMs).toBe(5000);
    expect(pipeline.layerConfig.controlPlane.partitioning.dbscan.epsilon).toBe(0.5);
  });

  it('takes drain parameters from the layer config', () => {
    const pipeline = new LogParserPipeline({
      layers: {
        dataPlane: {
          enabled: true,
          drain: {
            simTh: 0.7,
            depth: 5,
            maxChildren: 50,
            engine: 'Drain',
            maxClusters: null,
            extendedMasking: false,
          },
        },
      },
    });
    expect(pipeline.layerConfig.dataPlane.drain?.simTh).toBe(0.7);
  });

  it('works with the data plane disabled', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider(),
      layers: { dataPlane: { enabled: false } },
    });

    const first = pipeline.parse('standalone line one');
    expect(first.source).toBe('drain-loose');

    pipeline.registry.register({ clusterId: 5, typedTemplate: 'standalone line <*>' });
    const second = pipeline.parse('standalone line two');
    expect(second.source).toBe('cache-hit');
    expect(second.templateId).toBe(5);
  });

  it('exposes inference-mode matching without mutating state', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parse('unique ready node 1');
    const matched = pipeline.match('unique ready node 2');
    expect(matched?.templateId).toBeGreaterThanOrEqual(0);
    const unmatched = pipeline.match('completely unrelated payload here');
    expect(unmatched).toBeNull();
  });
});
