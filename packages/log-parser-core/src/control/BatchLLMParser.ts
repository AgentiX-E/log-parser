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

import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmTemplateResult,
  VariableAnnotation,
} from '../llm/ILLMProvider.js';
import { supportsBatching } from '../llm/ILLMProvider.js';
import { SelfReflectionLoop } from './SelfReflectionLoop.js';
import { TemplateRegex } from '../templating/TemplateRegex.js';
import { countPlaceholders } from '../templating/placeholders.js';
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

/** True when a group's template failed to explain all of its samples. */
function needsReflection(outcome: GroupParseOutcome | undefined): boolean {
  return outcome !== undefined && outcome.error === undefined && outcome.coverage < 1;
}

/**
 * Fold a reflection answer into an outcome.
 *
 * An answer is kept only when it covers at least as much as the template already
 * does *and* does not carry fewer placeholders, so a repair round can widen a
 * template but never narrow one. Coverage alone is not enough to catch
 * narrowing: a specialised template covers every member of the group it
 * specialises, which is exactly how `user <*>` becomes `user root`.
 */
function applyReflection(
  current: GroupParseOutcome,
  answer: LlmTemplateResult,
  coverage: number,
): GroupParseOutcome {
  const accepted =
    answer.template.length > 0 &&
    coverage >= current.coverage &&
    countPlaceholders(answer.template) >= countPlaceholders(current.template);

  return {
    ...current,
    template: accepted ? answer.template : current.template,
    variables: accepted ? answer.variables : current.variables,
    confidence: Math.max(current.confidence, answer.confidence),
    coverage: accepted ? coverage : current.coverage,
  };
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
  /**
   * Provider used only for self-reflection repair rounds. Defaults to the primary
   * `provider`, so existing callers are unchanged. Supplying a stronger model here
   * implements LibreLog's RQ6 (ACM TOSEM 2026): pay for the expensive model only on
   * groups whose first-pass template failed verification, not on all traffic. The
   * token ledger attributes every repair call to this provider's `modelId`, so the
   * extra spend is visible and priceable per model.
   */
  readonly reflectionProvider?: ILLMProvider;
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
  private readonly reflectionProvider: ILLMProvider;

  constructor(
    private readonly provider: ILLMProvider,
    private readonly ledger: TokenLedger,
    config: BatchLLMParserConfig = {},
  ) {
    this.maxGroupsPerCall = Math.max(1, config.maxGroupsPerCall ?? 8);
    this.maxEstimatedTokensPerCall = Math.max(256, config.maxEstimatedTokensPerCall ?? 6000);
    this.selfReflectionIterations = Math.max(1, config.selfReflectionIterations ?? 3);
    this.disableSelfReflection = config.disableSelfReflection ?? false;
    this.reflectionProvider = config.reflectionProvider ?? provider;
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
    // Repairs use the dedicated reflection provider when one was supplied, so a
    // stronger model is spent on residuals alone (LibreLog RQ6). The batch shape
    // follows the reflection provider's capability, not the primary's.
    if (!this.disableSelfReflection) {
      const reflector = this.reflectionProvider;
      if (supportsBatching(reflector)) {
        await this.reflectResiduals(groups, byPartition, { batchId, modelId }, reflector);
      } else {
        // A reflection provider without the batch capability keeps the original
        // shape: one group at a time, because no call could carry several.
        for (const group of groups) {
          const current = byPartition.get(group.partitionId);
          if (!current || current.coverage >= 1 || current.error !== undefined) continue;
          try {
            const refined = await this.reflect(group, current, { batchId, modelId });
            byPartition.set(group.partitionId, refined);
          } catch (error) {
            // A failed repair must not discard the template the first pass already
            // produced for every group; the outcome records the failure instead.
            byPartition.set(group.partitionId, {
              ...current,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    }

    return groups.map((group) => byPartition.get(group.partitionId)!);
  }

  /**
   * Repair residual groups in packs, one round at a time.
   *
   * The previous shape reflected group by group, so a batch of sixty groups could
   * cost up to `60 × selfReflectionIterations` sequential round-trips — three times
   * the extraction it was repairing, which defeated the point of packing. Here each
   * round packs the groups that still fail, so a round costs `ceil(failing / maxGroupsPerCall)`
   * calls instead of one per group.
   *
   * Each request carries the template currently in force, so the model edits rather
   * than regenerates; an answer is installed only when it covers at least as much of
   * the group as what is already there.
   */
  private async reflectResiduals(
    groups: readonly SampleGroup[],
    byPartition: Map<number, GroupParseOutcome>,
    context: { batchId: string; modelId: string },
    provider: IBatchLLMProvider,
  ): Promise<void> {
    // Same attribution rule as the single-group path: keep the caller's label
    // when reflecting with the primary, otherwise name the dedicated provider.
    const reflectionContext =
      provider === this.provider ? context : { ...context, modelId: provider.modelId };
    let pending = groups.filter((group) => needsReflection(byPartition.get(group.partitionId)));

    for (let round = 0; round < this.selfReflectionIterations && pending.length > 0; round++) {
      const stillFailing: SampleGroup[] = [];

      for (const pack of packGroups(pending, {
        maxGroupsPerCall: this.maxGroupsPerCall,
        maxEstimatedTokensPerCall: this.maxEstimatedTokensPerCall,
      })) {
        let answers: (LlmTemplateResult | undefined)[];
        try {
          answers = await this.reflectPack(pack, byPartition, reflectionContext, provider);
        } catch (error) {
          // Keep every first-pass outcome in the failed pack and stop retrying it:
          // `error` makes `needsReflection` false, so the next round skips it.
          const message = error instanceof Error ? error.message : String(error);
          for (const group of pack) {
            const current = byPartition.get(group.partitionId)!;
            byPartition.set(group.partitionId, { ...current, error: message });
          }
          continue;
        }

        for (let index = 0; index < pack.length; index++) {
          const group = pack[index]!;
          const current = byPartition.get(group.partitionId)!;
          const answer = answers[index];

          if (answer === undefined) {
            stillFailing.push(group);
            continue;
          }

          const refined = applyReflection(
            current,
            answer,
            this.coverageOf(answer.template, group.samples),
          );
          byPartition.set(group.partitionId, refined);
          if (refined.coverage < 1) stillFailing.push(group);
        }
      }

      pending = stillFailing;
    }
  }

  /** One reflection round-trip for a pack of groups. */
  private async reflectPack(
    pack: readonly SampleGroup[],
    byPartition: Map<number, GroupParseOutcome>,
    context: { batchId: string; modelId: string },
    provider: IBatchLLMProvider,
  ): Promise<(LlmTemplateResult | undefined)[]> {
    const startedAt = Date.now();
    const samples = pack.map((group) => group.samples);
    const currentTemplates = pack.map((group) => byPartition.get(group.partitionId)!.template);

    const result = await provider.extractTemplateBatches(samples, { currentTemplates });
    const usage = result.usage ?? { promptTokens: 0, completionTokens: 0 };
    const shares = attributeUsage(pack, usage.promptTokens, usage.completionTokens);

    this.ledger.record({
      modelId: context.modelId,
      tier: 'batch',
      batchId: context.batchId,
      partitionId: pack[0]!.partitionId,
      sampleCount: samples.reduce((sum, group) => sum + group.length, 0),
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      latencyMs: Date.now() - startedAt,
      outcome: 'template',
    });

    return pack.map((group, index) => {
      const answer = result.templates[index];
      if (answer === undefined) return undefined;
      const share = shares[index]!;
      const current = byPartition.get(group.partitionId)!;
      // Carry the per-group cost so the outcome stays attributable.
      byPartition.set(group.partitionId, {
        ...current,
        calls: current.calls + 1,
        promptTokens: current.promptTokens + share.promptTokens,
        completionTokens: current.completionTokens + share.completionTokens,
      });
      return answer;
    });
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
    // Attribute repair calls to the reflection provider. When it is the primary
    // (the default), keep the caller's modelId label so existing accounting is
    // bit-identical; with a dedicated provider, use that provider's own identity
    // so the extra spend is visible under its own price in the ledger.
    const reflectionModelId =
      this.reflectionProvider === this.provider ? context.modelId : this.reflectionProvider.modelId;
    const loop = new SelfReflectionLoop(this.reflectionProvider, {
      maxIterations: this.selfReflectionIterations,
      onCall: (result: LlmTemplateResult) => {
        const usage = result.usage ?? { promptTokens: 0, completionTokens: 0 };
        this.ledger.record({
          modelId: reflectionModelId,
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
    const accepted =
      refined.template.length > 0 &&
      coverage >= current.coverage &&
      countPlaceholders(refined.template) >= countPlaceholders(current.template);
    return {
      ...current,
      template: accepted ? refined.template : current.template,
      variables: accepted ? refined.variables : current.variables,
      confidence: Math.max(current.confidence, refined.confidence),
      coverage: accepted ? coverage : current.coverage,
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
