/**
 * Deterministic in-process providers used by the control-plane tests.
 *
 * These are *real implementations*, not mocks: `LongestCommonPrefixProvider`
 * derives a template from the samples with a genuine algorithm (position-wise
 * unison, the same rule Brain and Drain use), and `BatchEchoProvider` returns
 * one template per group. That keeps the tests honest — they exercise the same
 * code path a network provider would, without network flakiness, and the
 * resulting templates are genuinely correct or incorrect on their merits.
 */
import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
  VariableAnnotation,
} from '../../src/llm/ILLMProvider.js';

/** Token-wise union: a position is static when every sample agrees. */
export function deriveUnisonTemplate(samples: readonly string[]): string {
  const tokenized = samples.map((sample) => sample.trim().split(/\s+/).filter(Boolean));
  const first = tokenized[0] ?? [];
  if (first.length === 0) return '';

  const template = first.map((token, index) => {
    const shared = tokenized.every((tokens) => tokens[index] === token);
    return shared ? token : '<*>';
  });
  return template.join(' ');
}

/** Cost model: four characters per token, as used by the packer. */
export function estimateUsage(samples: readonly string[]): {
  promptTokens: number;
  completionTokens: number;
} {
  const promptTokens = Math.ceil(samples.join('\n').length / 4) + 40;
  const completionTokens = 12 + samples.length;
  return { promptTokens, completionTokens };
}

/** A provider that computes templates with a real algorithm. */
export class LongestCommonPrefixProvider implements ILLMProvider {
  readonly modelId: string;
  /** Number of calls, by group size, for assertions about batching. */
  readonly calls: number[] = [];
  private readonly failOn: ReadonlySet<number>;

  constructor(options: { modelId?: string; failOnCall?: readonly number[] } = {}) {
    this.modelId = options.modelId ?? 'reference/unison';
    this.failOn = new Set(options.failOnCall ?? []);
  }

  async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    const callIndex = this.calls.length;
    this.calls.push(logSamples.length);
    if (this.failOn.has(callIndex)) {
      throw new Error(`reference provider: simulated failure on call ${callIndex}`);
    }
    const template = deriveUnisonTemplate(logSamples);
    const variables: VariableAnnotation[] = template
      .split(' ')
      .map((token, position) => ({ token, position }))
      .filter((entry) => entry.token === '<*>')
      .map((entry) => ({ position: entry.position, value: '<*>', category: 'GENERIC' as const }));

    return {
      template,
      variables,
      confidence: 0.9,
      usage: estimateUsage(logSamples),
    };
  }
}

/** A provider that additionally supports cross-group batching. */
export class BatchEchoProvider extends LongestCommonPrefixProvider implements IBatchLLMProvider {
  readonly supportsBatching = true as const;
  /** Number of groups per batch call. */
  readonly batchSizes: number[] = [];

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    this.batchSizes.push(groups.length);
    const templates: LlmTemplateResult[] = groups.map((samples) => ({
      template: deriveUnisonTemplate(samples),
      variables: [],
      confidence: 0.9,
    }));
    const totalChars = groups.reduce((sum, samples) => sum + samples.join('\n').length, 0);
    return {
      templates,
      usage: {
        promptTokens: Math.ceil(totalChars / 4) + 40,
        completionTokens: 12 * groups.length,
      },
    };
  }
}

/**
 * A batch provider that answers for the first group only and omits usage.
 *
 * Real models do both: they return a short array when a group is unreadable, and
 * not every gateway reports token usage. The engine has to stay correct.
 */
export class SparseBatchProvider extends LongestCommonPrefixProvider implements IBatchLLMProvider {
  readonly supportsBatching = true as const;

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    const first = groups[0] ?? [];
    return {
      templates: [{ template: deriveUnisonTemplate(first), variables: [], confidence: 0.8 }],
    };
  }
}

/** A batch provider that reports no templates at all. */
export class EmptyBatchProvider extends LongestCommonPrefixProvider implements IBatchLLMProvider {
  readonly supportsBatching = true as const;

  async extractTemplateBatches(): Promise<LlmBatchExtractionResult> {
    return { templates: [] };
  }
}

/** A provider that rejects with a non-Error value, which real gateways also do. */
export class NonErrorRejectingProvider implements ILLMProvider {
  readonly modelId = 'reference/non-error';

  async extractTemplate(): Promise<LlmTemplateResult> {
    return Promise.reject('gateway returned 502 with an HTML body');
  }
}

/** A provider that always throws, for resilience tests. */
export class FailingProvider implements ILLMProvider {
  readonly modelId = 'reference/failing';
  calls = 0;

  async extractTemplate(): Promise<LlmTemplateResult> {
    this.calls += 1;
    throw new Error('provider unavailable');
  }
}

/**
 * Deterministic hashing embedding provider.
 *
 * A real vectoriser (not a stub): tokens are hashed into a fixed-width vector
 * and L2-normalised, which is the same trick `hashing trick` vectorisers use in
 * production when no model is available. Identical text yields identical
 * vectors, and texts sharing tokens are genuinely close in cosine space, so the
 * clustering assertions below test clustering rather than a mock's return value.
 */
export class HashingEmbeddingProvider {
  readonly modelId = 'reference/hashing';
  readonly dimension: number;
  /** Number of embed() calls, for assertions about wiring. */
  calls = 0;

  constructor(dimension = 32) {
    this.dimension = dimension;
  }

  async embed(texts: readonly string[]): Promise<{ vectors: Float32Array[] }> {
    this.calls += 1;
    const vectors = texts.map((text) => this.embedOne(text));
    return { vectors };
  }

  private embedOne(text: string): Float32Array {
    const vector = new Float32Array(this.dimension);
    for (const token of text.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
      vector[hash(token) % this.dimension]! += 1;
    }
    let norm = 0;
    for (const value of vector) norm += value * value;
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < vector.length; i++) vector[i]! /= norm;
    }
    return vector;
  }
}

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/**
 * A batch provider that answers a repair request by specialising the template.
 *
 * Models do exactly this: asked to repair `user <*> login` for a group whose
 * second line is longer, returning the literal line that covers the first one
 * raises coverage from 0.5 to 0.5 while destroying the template. A coverage-only
 * acceptance rule accepts it; the engine must refuse.
 */
export class NarrowingBatchProvider
  extends LongestCommonPrefixProvider
  implements IBatchLLMProvider
{
  readonly supportsBatching = true as const;

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
    options?: { readonly currentTemplates?: readonly string[] },
  ): Promise<LlmBatchExtractionResult> {
    const templates: LlmTemplateResult[] = groups.map((samples) => ({
      template:
        options?.currentTemplates === undefined
          ? deriveUnisonTemplate(samples)
          : (samples[samples.length - 1] ?? ''),
      variables: [],
      confidence: 0.99,
    }));
    return { templates, usage: { promptTokens: 20, completionTokens: 8 * groups.length } };
  }
}
