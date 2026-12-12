/**
 * Batched LLM template extraction with budgeted self-reflection.
 *
 * Shape of the pipeline this implements:
 *
 * ```
 * partitions ──pack──▶ [group A, group B, … group N] ──one round-trip──▶ N templates
 *                              │
 *                              └─ per-group verification
 *                                     └─ failures only ──▶ self-reflection (≤3 calls)
 * ```
 *
 * Why this order matters:
 * - The first pass is amortised: one system prompt, one schema, N groups.
 * - Verification is deterministic and free, so the expensive loop only pays for
 *   the groups that actually failed.
 * - The fallback path (provider without batch support) degrades to per-group
 *   calls, so a user-supplied `ILLMProvider` keeps working unchanged.
 *
 * This is the mechanism behind LogBatcher's "≥106% cost reduction" and
 * LogParser-LLM's ~272 calls per 3.6M-line dataset: the tree absorbs the
 * traffic, the batch absorbs the misses, and reflection only sees residuals.
 */

import type { ILLMProvider, LlmTemplateResult, VariableAnnotation } from '../llm/ILLMProvider.js';
import { supportsBatching } from '../llm/ILLMProvider.js';
import { SelfReflectionLoop } from './SelfReflectionLoop.js';
import { TemplateRegex } from '../templating/TemplateRegex.js';
import type { TokenLedger } from './TokenLedger.js';

/** One partition's representative samples. */
export interface SampleGroup {
  /** Partition identifier, unique within one batch. */
  readonly partitionId: number;
  /** Representative log messages selected by the sampler. */
  readonly samples: readonly string[];
}

/** Outcome for one partition. */
export interface GroupParseOutcome {
  readonly partitionId: number;
  readonly template: string;
  readonly variables: readonly VariableAnnotation[];
  readonly confidence: number;
  /** Share of the group's samples covered by the final template, in [0, 1]. */
  readonly coverage: number;
  /** Number of LLM round-trips spent on this partition. */
  readonly calls: number;
  /** Prompt tokens attributed to this partition. */
  readonly promptTokens: number;
  /** Completion tokens attributed to this partition. */
  readonly completionTokens: number;
  /** True when the first pass came from a cross-group batch call. */
  readonly batched: boolean;
  /** Populated when the provider failed for this partition. */
  readonly error?: string;
}

/** Configuration for {@link BatchLLMParser}. */
export interface BatchLLMParserConfig {
  /** Maximum groups packed into a single round-trip. Default 8. */
  readonly maxGroupsPerCall?: number;
  /** Maximum estimated prompt tokens per round-trip. Default 6000. */
  readonly maxEstimatedTokensPerCall?: number;
  /** Self-reflection budget per failing group. Default 3. */
  readonly selfReflectionIterations?: number;
  /** Disable self-reflection entirely (ablation switch). Default false. */
  readonly disableSelfReflection?: boolean;
}

/** Rough token estimate used for packing. Four characters ≈ one token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Pack groups into calls under both a group-count and a token ceiling.
 *
 * Exported for testing and for the ablation harness, which needs to exercise
 * different pack sizes without going through the pipeline.
 */
export function packGroups(
  groups: readonly SampleGroup[],
  options: { readonly maxGroupsPerCall: number; readonly maxEstimatedTokensPerCall: number },
): SampleGroup[][] {
  const packs: SampleGroup[][] = [];
  let current: SampleGroup[] = [];
  let currentTokens = 0;

  for (const group of groups) {
    const groupTokens = group.samples.reduce((sum, sample) => sum + estimateTokens(sample), 0);
    const wouldExceedGroups = current.length >= options.maxGroupsPerCall;
    const wouldExceedTokens = currentTokens + groupTokens > options.maxEstimatedTokensPerCall;

    if (current.length > 0 && (wouldExceedGroups || wouldExceedTokens)) {
      packs.push(current);
      current = [];
      currentTokens = 0;
    }

    current.push(group);
    currentTokens += groupTokens;
  }

  if (current.length > 0) packs.push(current);
  return packs;
}

/**
 * Split a batch's usage proportionally to each group's estimated input size.
 *
 * Exported because the split is part of the cost contract: a caller that wants
 * per-group accounting outside the parser must get the same numbers.
 */
export function attributeUsage(
  groups: readonly SampleGroup[],
  promptTokens: number,
  completionTokens: number,
): Array<{ promptTokens: number; completionTokens: number }> {
  const weights = groups.map((group) =>
    group.samples.reduce((sum, sample) => sum + estimateTokens(sample), 0),
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  return groups.map((_, index) => {
    if (totalWeight === 0) {
      return {
        promptTokens: promptTokens / groups.length,
        completionTokens: completionTokens / groups.length,
      };
    }
    return {
      promptTokens: (promptTokens * weights[index]!) / totalWeight,
      completionTokens: (completionTokens * weights[index]!) / totalWeight,
    };
  });
}

/** Batch extraction engine. Stateless apart from the ledger it writes to. */
export class BatchLLMParser {
  private readonly maxGroupsPerCall: number;
  private readonly maxEstimatedTokensPerCall: number;
  private readonly selfReflectionIterations: number;
  private readonly disableSelfReflection: boolean;

  constructor(
    private readonly provider: ILLMProvider,
    private readonly ledger: TokenLedger,
    config: BatchLLMParserConfig = {},
  ) {
    this.maxGroupsPerCall = Math.max(1, config.maxGroupsPerCall ?? 8);
    this.maxEstimatedTokensPerCall = Math.max(256, config.maxEstimatedTokensPerCall ?? 6000);
    this.selfReflectionIterations = Math.max(1, config.selfReflectionIterations ?? 3);
    this.disableSelfReflection = config.disableSelfReflection ?? false;
  }

  /**
   * Extract one template per group, minimising round-trips.
   *
   * Always returns one outcome per input group, in order. Provider failures are
   * contained per pack: a failing batch is retried group-by-group, and a failing
   * group yields an empty template with `error` set instead of aborting the run.
   */
  async parseGroups(
    groups: readonly SampleGroup[],
    options: { readonly batchId?: string; readonly modelId?: string } = {},
  ): Promise<GroupParseOutcome[]> {
    if (groups.length === 0) return [];

    const batchId = options.batchId ?? `batch-${Date.now()}`;
    const modelId = options.modelId ?? this.provider.modelId;
    const packs = packGroups(groups, {
      maxGroupsPerCall: this.maxGroupsPerCall,
      maxEstimatedTokensPerCall: this.maxEstimatedTokensPerCall,
    });

    const byPartition = new Map<number, GroupParseOutcome>();

    for (const pack of packs) {
      const firstPass = await this.firstPass(pack, { batchId, modelId });
      for (const outcome of firstPass) byPartition.set(outcome.partitionId, outcome);
    }

    // Second pass: only for groups whose template does not cover all samples.
    if (!this.disableSelfReflection) {
      for (const group of groups) {
        const current = byPartition.get(group.partitionId);
        if (!current || current.coverage >= 1 || current.error !== undefined) continue;
        const refined = await this.reflect(group, current, { batchId, modelId });
        byPartition.set(group.partitionId, refined);
      }
    }

    return groups.map((group) => byPartition.get(group.partitionId)!);
  }

  private async firstPass(
    pack: readonly SampleGroup[],
    context: { batchId: string; modelId: string },
  ): Promise<GroupParseOutcome[]> {
    if (pack.length === 1 || !supportsBatching(this.provider)) {
      return this.perGroupFirstPass(pack, context);
    }

    const startedAt = Date.now();
    try {
      const result = await this.provider.extractTemplateBatches(pack.map((g) => g.samples));
      const latency = Date.now() - startedAt;
      const usage = result.usage ?? { promptTokens: 0, completionTokens: 0 };
      const shares = attributeUsage(pack, usage.promptTokens, usage.completionTokens);

      this.ledger.record({
        modelId: context.modelId,
        tier: 'batch',
        batchId: context.batchId,
        partitionId: pack[0]!.partitionId,
        sampleCount: pack.reduce((sum, g) => sum + g.samples.length, 0),
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        latencyMs: latency,
        outcome: result.templates.length > 0 ? 'template' : 'empty',
      });

      return pack.map((group, index) => {
        const template = result.templates[index];
        const share = shares[index]!;
        const coverage =
          template && template.template ? this.coverageOf(template.template, group.samples) : 0;
        return {
          partitionId: group.partitionId,
          template: template?.template ?? '',
          variables: template?.variables ?? [],
          confidence: template?.confidence ?? 0,
          coverage,
          calls: 1,
          promptTokens: share.promptTokens,
          completionTokens: share.completionTokens,
          batched: true,
        };
      });
    } catch (error) {
      // A batch failure must not sink the whole pipeline: retry per group so a
      // single malformed group cannot poison its neighbours.
      const fallback = await this.perGroupFirstPass(pack, context);
      return fallback.map((outcome) => ({
        ...outcome,
        error: outcome.error ?? (error instanceof Error ? error.message : String(error)),
      }));
    }
  }

  private async perGroupFirstPass(
    pack: readonly SampleGroup[],
    context: { batchId: string; modelId: string },
  ): Promise<GroupParseOutcome[]> {
    const outcomes: GroupParseOutcome[] = [];
    for (const group of pack) {
      const startedAt = Date.now();
      try {
        const result = await this.provider.extractTemplate(group.samples);
        const latency = Date.now() - startedAt;
        const usage = result.usage ?? { promptTokens: 0, completionTokens: 0 };
        this.ledger.record({
          modelId: context.modelId,
          tier: 'cold-start',
          batchId: context.batchId,
          partitionId: group.partitionId,
          sampleCount: group.samples.length,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          latencyMs: latency,
          outcome: result.template ? 'template' : 'empty',
        });
        outcomes.push({
          partitionId: group.partitionId,
          template: result.template,
          variables: result.variables,
          confidence: result.confidence,
          coverage: this.coverageOf(result.template, group.samples),
          calls: 1,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          batched: false,
        });
      } catch (error) {
        outcomes.push({
          partitionId: group.partitionId,
          template: '',
          variables: [],
          confidence: 0,
          coverage: 0,
          calls: 1,
          promptTokens: 0,
          completionTokens: 0,
          batched: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return outcomes;
  }

  private async reflect(
    group: SampleGroup,
    current: GroupParseOutcome,
    context: { batchId: string; modelId: string },
  ): Promise<GroupParseOutcome> {
    const loop = new SelfReflectionLoop(this.provider, {
      maxIterations: this.selfReflectionIterations,
      onCall: (result: LlmTemplateResult) => {
        const usage = result.usage ?? { promptTokens: 0, completionTokens: 0 };
        this.ledger.record({
          modelId: context.modelId,
          tier: 'loose',
          batchId: context.batchId,
          partitionId: group.partitionId,
          sampleCount: group.samples.length,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          outcome: result.template ? 'template' : 'empty',
        });
      },
    });

    const unmatched = loop.verify(current.template, group.samples);
    if (unmatched.length === 0) return current;

    const refined = await loop.refine(unmatched);
    const usage = refined.callUsages.reduce(
      (acc, u) => ({
        promptTokens: acc.promptTokens + u.promptTokens,
        completionTokens: acc.completionTokens + u.completionTokens,
      }),
      { promptTokens: 0, completionTokens: 0 },
    );

    const coverage = this.coverageOf(refined.template, group.samples);
    return {
      ...current,
      template:
        coverage >= current.coverage && refined.template ? refined.template : current.template,
      variables: refined.template ? refined.variables : current.variables,
      confidence: Math.max(current.confidence, refined.confidence),
      coverage: Math.max(current.coverage, coverage),
      calls: current.calls + refined.iterations,
      promptTokens: current.promptTokens + usage.promptTokens,
      completionTokens: current.completionTokens + usage.completionTokens,
    };
  }

  private coverageOf(template: string, samples: readonly string[]): number {
    if (!template) return 0;
    if (samples.length === 0) return 1;
    const regex = new TemplateRegex(template);
    const covered = samples.filter((sample) => regex.matchStrict(sample)).length;
    return covered / samples.length;
  }
}
