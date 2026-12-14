/**
 * Review must not merge two events.
 *
 * Measured on the six-corpus paid run: template review raised FTA on Proxifier by
 * 15pp and destroyed HDFS, 60.0% → 26.7%. The mechanism is the same in both cases —
 * the model widens a literal into a placeholder — and the difference is whether the
 * widened template also describes a *sibling* cluster. When it does, one answer
 * collapses two events and both lose their identity.
 *
 * These tests pin the guard at the pipeline boundary: a widening that swallows a
 * sibling is refused, a widening that does not is installed.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '../../src/llm/ILLMProvider.js';

const A_LINES = Array.from({ length: 6 }, () => 'disk read 123 bytes from sda');
const B_LINES = Array.from({ length: 6 }, () => 'disk read 10.0.0.1 bytes from sdb');
const B_SAME_SUFFIX = Array.from({ length: 6 }, () => 'disk read 10.0.0.1 bytes from sda');

/**
 * A provider that fails its first call and answers every later one with a fixed
 * template.
 *
 * The first call is the miss-resolution stage, which would otherwise adopt the same
 * answer before review ever runs; failing it isolates review, which is the stage
 * under test.
 */
class FailFirstProvider implements ILLMProvider, IBatchLLMProvider {
  readonly modelId = 'test/fail-first';
  readonly supportsBatching = true as const;
  calls = 0;

  constructor(private readonly answer: string) {}

  async extractTemplate(): Promise<LlmTemplateResult> {
    return this.answerOnce();
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    this.calls += 1;
    if (this.calls === 1) throw new Error('test: first call fails on purpose');
    return {
      templates: groups.map(() => ({
        template: this.answer,
        variables: [],
        confidence: 0.95,
      })),
      usage: { promptTokens: 20, completionTokens: 8 },
    };
  }

  private answerOnce(): Promise<LlmTemplateResult> {
    this.calls += 1;
    if (this.calls === 1)
      return Promise.reject(new Error('test: first call fails on purpose')) as never;
    return Promise.resolve({
      template: this.answer,
      variables: [],
      confidence: 0.95,
      usage: { promptTokens: 10, completionTokens: 4 },
    });
  }
}

function buildPipeline(answer: string, minCoverage = 0.9, simTh = 0.9): LogParserPipeline {
  return new LogParserPipeline({
    llmProvider: new FailFirstProvider(answer),
    // Two shapes that only differ in the device: close enough for a partitioner to
    // merge, far enough that they are distinct events.
    drain: { simTh, depth: 4, maxChildren: 100 },
    layers: {
      controlPlane: {
        enabled: true,
        partitioning: { method: 'single', keepNoiseAsSingletons: true },
        sampling: { method: 'entropy-dpp', samplesPerBatch: 5 },
        batch: { maxSize: 50, maxWaitMs: 5000, maxClustersPerCall: 8 },
        templateReview: {
          enabled: true,
          minClusterSize: 2,
          maxClusters: 32,
          samplesPerCluster: 3,
          minConfidence: 0.1,
          minCoverage,
        },
        selfReflection: { enabled: false, maxIterations: 3 },
      },
    },
  });
}

describe('LogParserPipeline — review collisions', () => {
  it('refuses a widening that would swallow a sibling cluster', async () => {
    // Both clusters share every literal and differ only in how the value at the
    // third position is typed (`<NUM>` vs `<IP>`). The review answer widens that
    // placeholder to `<*>`; it erases no literal, so the value gate passes and the
    // collision guard is what refuses it — the widened shape is compatible with the
    // sibling's `<IP>` at that position.
    const pipeline = buildPipeline('disk read <*> bytes from sda');
    pipeline.parseBatch([...A_LINES, ...B_SAME_SUFFIX]);
    await pipeline.flush();

    expect(pipeline.stats.reviewCollisions).toBeGreaterThan(0);
    expect(pipeline.stats.reviewAccepted).toBe(0);
    expect(pipeline.match('disk read 3 bytes from sda')?.abstractTemplate).toBe(
      'disk read <*> bytes from sda',
    );
  });

  it('refuses an answer that no longer accounts for the cluster it reviews', async () => {
    // `low-coverage` already rejects an answer that explains too few of the
    // *sampled* lines. This is the stricter check behind it: every recorded member,
    // matched as a whole template. Here the seventh line carries a trailing word, so
    // the sampled three can all agree while the cluster as a whole does not — and
    // installing the answer would orphan that line.
    // `simTh` is low on purpose: the seventh line has to land in the same cluster
    // for the gate to see it at all, and it differs only in the device.
    const pipeline = buildPipeline('disk read <*> <*> from sda', 0.1, 0.5);
    pipeline.parseBatch([...A_LINES, 'disk read 7 bytes from sdb']);
    await pipeline.flush();

    expect(pipeline.stats.reviewUnsupported).toBe(1);
    expect(pipeline.stats.reviewAccepted).toBe(0);
  });

  it('installs a widening that leaves the sibling untouched', async () => {
    const pipeline = buildPipeline('disk read <*> bytes from sda');
    pipeline.parseBatch([...A_LINES, ...B_LINES]);
    await pipeline.flush();

    expect(pipeline.stats.reviewCollisions).toBe(0);
    expect(pipeline.stats.reviewAccepted).toBeGreaterThan(0);
    expect(pipeline.match('disk read 3 bytes from sda')?.abstractTemplate).toBe(
      'disk read <*> bytes from sda',
    );
  });
});
