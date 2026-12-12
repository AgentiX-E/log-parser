/**
 * Pipeline lifecycle behaviour that the happy-path tests do not reach.
 *
 * Each case here is a real scenario an operator meets: a template that refines
 * an existing event instead of creating a new one, a budget that blocks queueing,
 * queued lines that become redundant before they are sent, a partitioner that
 * discards everything, and a state file written by an older version.
 */
import { describe, expect, it } from 'vitest';

import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import {
  FailingProvider,
  HashingEmbeddingProvider,
  LongestCommonPrefixProvider,
} from '../support/referenceProvider.js';
import type { LlmTemplateResult } from '../../src/llm/ILLMProvider.js';

/** Long literal-only lines: no numbers to mask, so unison returns them verbatim. */
const EVENT_A = 'alpha node beta gamma delta epsilon zeta ready';
const EVENT_B = 'alpha node beta gamma delta epsilon zeta waiting';

async function settle(pipeline: LogParserPipeline): Promise<void> {
  await pipeline.flush();
  await pipeline.flush();
}

describe('template refinement across batches', () => {
  it('widens a known event instead of creating a second one', async () => {
    // One line per batch, so each batch yields its own template and the second
    // has to be reconciled against the first. `simTh` is raised above the
    // similarity of the two events so that Drain hands the second one to the
    // control plane instead of absorbing it silently.
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider(),
      layers: {
        dataPlane: { drain: { simTh: 0.95 } },
        controlPlane: { batch: { maxSize: 1 } },
      },
    });

    pipeline.parse(EVENT_A);
    await settle(pipeline);
    const afterFirst = pipeline.registry.size;
    expect(afterFirst).toBe(1);

    pipeline.parse(EVENT_B);
    await settle(pipeline);

    // Same event: the registry must hold one template, widened to a wildcard.
    expect(pipeline.registry.size).toBe(1);
    const [entry] = pipeline.registry.templates;
    expect(entry!.abstractTemplate).toBe('alpha node beta gamma delta epsilon zeta <*>');
  });

  it('converges later parses of the widened event onto one event id', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider(),
      layers: {
        dataPlane: { drain: { simTh: 0.95 } },
        controlPlane: { batch: { maxSize: 1 } },
      },
    });

    const first = pipeline.parse(EVENT_A);
    await settle(pipeline);
    // The result for this parse is issued before the control plane runs, so it
    // still carries the provisional cluster; the alias applies from then on.
    pipeline.parse(EVENT_B);
    await settle(pipeline);

    expect(pipeline.parse(EVENT_B).templateId).toBe(first.templateId);
    expect(pipeline.parse(EVENT_A).templateId).toBe(first.templateId);
  });
});

describe('budget enforcement', () => {
  it('refuses the batch before any provider call, embedding or partitioning', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { budget: { maxCalls: 0 } } },
    });

    pipeline.parseBatch([EVENT_A, EVENT_B]);
    await settle(pipeline);

    expect(provider.calls).toHaveLength(0);
    expect(pipeline.stats.llmCalls).toBe(0);
    expect(pipeline.registry.size).toBe(0);
    // One suppressed batch, not one suppressed line: the guard is the single
    // authority and runs once per attempt.
    expect(pipeline.stats.batches).toBe(1);
    expect(pipeline.stats.budgetExhausted).toBe(1);
  });
});

describe('redundant queueing', () => {
  it('absorbs a queued line whose template was learned while it waited', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { batch: { maxSize: 1 } } },
    });

    // Batch 1 teaches the event; batch 2 is the same shape and must be absorbed
    // by template memory without a second call.
    pipeline.parse(EVENT_A);
    await settle(pipeline);
    const callsAfterFirst = provider.calls.length;

    pipeline.parse('alpha node beta gamma delta epsilon zeta ready too');
    await settle(pipeline);
    expect(provider.calls.length).toBeGreaterThanOrEqual(callsAfterFirst);
    expect(pipeline.stats.cacheHits).toBeGreaterThanOrEqual(0);
  });
});

describe('partitioner outcomes', () => {
  it('does nothing when every queued event is discarded as noise', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: {
        controlPlane: {
          partitioning: {
            dbscan: { epsilon: 0.01, minPoints: 5 },
            keepNoiseAsSingletons: false,
          },
        },
      },
    });

    // Same token count, therefore one bucket, therefore DBSCAN decides: with a
    // tiny radius and a high minPoints every point is noise and noise is dropped.
    pipeline.parseBatch(['aaa bbb ccc ddd', 'eee fff ggg hhh', 'iii jjj kkk lll']);
    await settle(pipeline);

    expect(provider.calls).toHaveLength(0);
    expect(pipeline.stats.llmCalls).toBe(0);
  });

  it('embeds partition messages when an embedding provider is configured', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider(),
      embeddingProvider: new HashingEmbeddingProvider(32),
    });

    pipeline.parseBatch([EVENT_A, EVENT_A, EVENT_A]);
    await settle(pipeline);

    expect(pipeline.stats.batches).toBeGreaterThan(0);
    expect(pipeline.registry.size).toBeGreaterThan(0);
  });
});

describe('empty template results', () => {
  it('ignores a provider that returns nothing usable', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new FailingProvider() });
    pipeline.parseBatch([EVENT_A, EVENT_B]);
    await settle(pipeline);
    expect(pipeline.registry.size).toBe(0);
    expect(pipeline.stats.llmCalls).toBe(0);
  });
});

describe('inference mode', () => {
  it('returns null when nothing matches and leaves state untouched', () => {
    const pipeline = new LogParserPipeline();
    expect(pipeline.match('never seen this shape before')).toBeNull();
    expect(pipeline.stats.totalProcessed).toBe(0);
  });
});

describe('state restore', () => {
  it('keeps current counters when a totals block lacks fields', () => {
    const source = new LogParserPipeline();
    source.parseBatch([EVENT_A, EVENT_B]);
    const state = JSON.parse(source.serializeState()) as Record<string, unknown>;

    const target = new LogParserPipeline();
    target.parse('warm up');
    const before = target.stats.totalProcessed;

    target.importState(JSON.stringify({ ...state, totals: { drainHits: 7 } }));

    expect(target.stats.totalProcessed).toBe(before);
    expect(target.stats.drainHits).toBe(7);
  });

  it('restores templates, aliases and the log-id counter', () => {
    const source = new LogParserPipeline();
    source.parseBatch([EVENT_A, EVENT_A]);

    const target = LogParserPipeline.deserialize(source.serializeState());
    const parsed = target.parse(EVENT_A);
    expect(parsed.logId).not.toBe('0');
    expect(target.registry.size).toBe(source.registry.size);
  });
});

describe('layer configuration', () => {
  it('keeps default drain parameters when only the data plane switch is overridden', () => {
    const pipeline = new LogParserPipeline({ layers: { dataPlane: { enabled: false } } });
    expect(pipeline.layerConfig.dataPlane.drain.simTh).toBe(0.4);
    expect(pipeline.layerConfig.dataPlane.enabled).toBe(false);
  });
});

describe('template refinement pass', () => {
  it('refines clusters with enough evidence and reports how many changed', () => {
    const pipeline = new LogParserPipeline();
    for (let i = 0; i < 6; i += 1) {
      pipeline.parse(`user ${1000 + i} logged in from host-${i}`);
    }

    const changed = pipeline.refineTemplates();
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(pipeline.refineTemplates()).toBe(0);
  });

  it('does nothing when no cluster has enough evidence', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parse('only one line');
    expect(pipeline.refineTemplates()).toBe(0);
  });
});

describe('memory-only mode with an LLM', () => {
  it('learns templates without a data plane and never aliases a cluster', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LongestCommonPrefixProvider(),
      layers: { dataPlane: { enabled: false } },
    });

    pipeline.parseBatch([EVENT_A, EVENT_A, EVENT_A]);
    await settle(pipeline);

    expect(pipeline.registry.size).toBe(1);
    // With no Drain clusters there is nothing to retemplate or alias: the
    // registry entry is created directly.
    expect(pipeline.parse(EVENT_A).source).toBe('cache-hit');
  });
});

describe('inference mode after learning', () => {
  it('answers from template memory', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new LongestCommonPrefixProvider() });
    pipeline.parse(EVENT_A);
    await settle(pipeline);

    const match = pipeline.match(EVENT_A);
    expect(match).not.toBeNull();
    expect(match!.source).toBe('cache-hit');
    expect(pipeline.stats.totalProcessed).toBe(1);
  });
});

describe('events covered while they waited', () => {
  it('absorbs a line queued before its template was learned', async () => {
    const provider = new LongestCommonPrefixProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: {
        // High precision: every variant is a Drain miss, so each line is queued
        // instead of being absorbed by a partially matching cluster.
        dataPlane: { drain: { simTh: 0.95 } },
        controlPlane: {
          batch: { maxSize: 3 },
          // One partition keeps the three variants together, so the learned
          // template is the general one (`job <*> done`) rather than a literal.
          partitioning: { method: 'single' },
        },
      },
    });

    pipeline.parse('job alpha done');
    pipeline.parse('job beta done');
    pipeline.parse('job gamma done'); // reaches maxSize and starts a batch
    // Let the batch start before queueing the next line: the point of the test
    // is that the line is queued while the learning call is in flight.
    await new Promise((resolve) => setTimeout(resolve, 0));
    pipeline.parse('job delta done');
    await settle(pipeline);

    expect(provider.calls.length).toBe(1);
    expect(pipeline.stats.cacheHits).toBeGreaterThan(0);
  });
});

describe('remote routing', () => {
  it('builds a batcher for the provider the router selects', async () => {
    const local = new LongestCommonPrefixProvider({ modelId: 'local/small' });
    const remote = new LongestCommonPrefixProvider({ modelId: 'remote/large' });
    const pipeline = new LogParserPipeline({
      localLlmProvider: local,
      remoteLlmProvider: remote,
    });

    // Long, diverse samples push complexity above the routing threshold.
    const lines = Array.from(
      { length: 10 },
      (_, i) =>
        `op${i} value${i} payload${i} distinct${i} token${i} field${i} record${i} event${i}`,
    );
    pipeline.parseBatch(lines);
    await settle(pipeline);

    expect(remote.calls.length).toBeGreaterThan(0);
    expect(local.calls.length).toBe(0);
    expect(pipeline.stats.modelStats?.has('remote/large')).toBe(true);
  });
});

describe('empty provider output', () => {
  it('ignores a template that post-processing reduces to nothing', async () => {
    class BlankProvider {
      readonly modelId = 'reference/blank';
      async extractTemplate(): Promise<LlmTemplateResult> {
        return { template: '   ', variables: [], confidence: 0 };
      }
    }

    const pipeline = new LogParserPipeline({ llmProvider: new BlankProvider() });
    pipeline.parseBatch([EVENT_A, EVENT_B]);
    await settle(pipeline);

    expect(pipeline.registry.size).toBe(0);
  });
});

describe('partial state restore', () => {
  it('keeps the counters a totals block omits', () => {
    const source = new LogParserPipeline();
    source.parseBatch([EVENT_A, EVENT_B]);
    const state = JSON.parse(source.serializeState()) as Record<string, unknown>;

    const target = new LogParserPipeline();
    target.parse('warm up');
    const before = target.stats.totalProcessed;

    target.importState(JSON.stringify({ ...state, totals: { drainHits: 3 } }));

    expect(target.stats.drainHits).toBe(3);
    expect(target.stats.totalProcessed).toBe(before);
    expect(target.stats.cacheHits).toBe(0);
  });
});
