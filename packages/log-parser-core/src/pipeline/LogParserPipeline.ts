import { DrainDataPlane, type DrainDataPlaneConfig } from '../data/DrainDataPlane.js';
import type { ILLMProvider } from '../llm/ILLMProvider.js';
import type { IEmbeddingProvider } from '../embedding/IEmbeddingProvider.js';
import type { MultiLangTokenizer } from '../preprocessing/MultiLangTokenizer.js';
import type { LogInputAdapter } from '../preprocessing/adapters/LogInputAdapter.js';
import type { VariableTypeClassifier } from '../classifier/VariableTypeClassifier.js';
import { PartitioningEngine, type MissEvent } from '../control/PartitioningEngine.js';
import { MissAccumulator } from '../control/MissAccumulator.js';
import { ModelRouter } from '../control/ModelRouter.js';
import {
  BatchLLMParser,
  type GroupParseOutcome,
  type SampleGroup,
} from '../control/BatchLLMParser.js';
import { EntropyDppSampler } from '../control/EntropyDppSampler.js';
import { PostProcessor } from '../control/PostProcessor.js';
import { BudgetGuard, TokenLedger, type ModelPricing } from '../control/TokenLedger.js';
import { AdaptiveTemplateCache } from '../cache/AdaptiveTemplateCache.js';
import { TemplateRegistry } from '../cache/TemplateRegistry.js';
import { GranularityCalibrator } from '../granularity/GranularityCalibrator.js';
import type { GranularityConfig } from '../granularity/GranularityDistance.js';
import { SynLogTemplateRefiner } from '../control/SynLogTemplateRefiner.js';
import type { RefinementInput } from '../control/SynLogTemplateRefiner.js';
import { toAbstractTemplate } from '../templating/TemplateCanonicalizer.js';
import type { LogParseResult, PipelineLayerConfig, PipelineStats } from './types.js';
import { defaultPipelineConfig } from './types.js';

/**
 * Configuration for constructing a LogParserPipeline.
 *
 * All providers are optional. When omitted:
 * - llmProvider undefined → pure drain-ts mode (zero LLM)
 * - embeddingProvider undefined → built-in TF-IDF fallback
 */
export interface LogParserPipelineConfig {
  /** LLM provider. undefined = pure drain-ts mode. */
  readonly llmProvider?: ILLMProvider;
  /** Embedding provider. undefined = built-in TF-IDF. */
  readonly embeddingProvider?: IEmbeddingProvider;
  /** Model router for multi-model LLM selection. Auto-created if local+remote providers given. */
  readonly modelRouter?: ModelRouter;
  /** Local (fast/free) LLM provider for ModelRouter routing. */
  readonly localLlmProvider?: ILLMProvider;
  /** Remote (powerful) LLM provider for ModelRouter routing. */
  readonly remoteLlmProvider?: ILLMProvider;
  /** Pipeline layer configuration (merged with defaults). */
  readonly layers?: Partial<PipelineLayerConfig>;
  /** Pre-configured multi-language tokenizer (optional). */
  readonly tokenizer?: MultiLangTokenizer;
  /** Pre-configured log input adapter (optional). */
  readonly adapter?: LogInputAdapter;
  /** Pre-configured variable type classifier (optional). */
  readonly classifier?: VariableTypeClassifier;
  /** Drain engine configuration (drain-ts v1.1+). */
  readonly drain?: DrainDataPlaneConfig;
  /** Price table used for cost estimation in stats. Merged over the defaults. */
  readonly pricing?: Readonly<Record<string, ModelPricing>>;
  /** Detailed ledger capacity (ring buffer). Default 1000. */
  readonly ledgerCapacity?: number;
}

/**
 * Deep-merge layer config so that a partial `layers` object cannot drop nested
 * defaults such as `batch.maxWaitMs` when the caller only overrides `maxSize`.
 */
function mergeLayerConfig(partial: Partial<PipelineLayerConfig>): PipelineLayerConfig {
  const base = defaultPipelineConfig();
  return {
    dataPlane: {
      ...base.dataPlane,
      ...partial.dataPlane,
      drain: partial.dataPlane?.drain
        ? { ...base.dataPlane.drain, ...partial.dataPlane.drain }
        : base.dataPlane.drain,
    },
    controlPlane: {
      ...base.controlPlane,
      ...partial.controlPlane,
      batch: { ...base.controlPlane.batch, ...partial.controlPlane?.batch },
      partitioning: {
        ...base.controlPlane.partitioning,
        ...partial.controlPlane?.partitioning,
        dbscan: {
          ...base.controlPlane.partitioning.dbscan,
          ...partial.controlPlane?.partitioning?.dbscan,
        },
      },
      sampling: { ...base.controlPlane.sampling, ...partial.controlPlane?.sampling },
      selfReflection: {
        ...base.controlPlane.selfReflection,
        ...partial.controlPlane?.selfReflection,
      },
      budget: partial.controlPlane?.budget ?? base.controlPlane.budget,
    },
    tokenization: { ...base.tokenization, ...partial.tokenization },
  };
}

/**
 * Main pipeline facade for intelligent log parsing.
 *
 * Composes the data plane (drain-ts), optional control plane (LLM),
 * and optional embedding layer into a single entry point.
 *
 * **Cost model** (in order of impact):
 * 1. The Drain prefix tree absorbs every line it already knows: zero LLM.
 * 2. A learned template that matches loosely (structure identical, placeholder
 *    type different) is adopted instead of being sent to the LLM.
 * 3. Remaining misses are partitioned, sampled for information, and packed into
 *    as few LLM round-trips as possible.
 * 4. Only partitions whose template fails deterministic verification are
 *    self-reflected, and never beyond `selfReflection.maxIterations`.
 * 5. A budget guard can stop all of the above once a spend ceiling is reached.
 *
 * @example Pure drain-ts (zero LLM, zero network)
 * ```typescript
 * const pipeline = new LogParserPipeline();
 * ```
 *
 * @example With LLM enhancement
 * ```typescript
 * const pipeline = new LogParserPipeline({ llmProvider: myLlm });
 * ```
 */
/**
 * Control-plane collaborators.
 *
 * They are created together or not at all, so the invariant is structural
 * instead of being re-checked (and half-defended) on every batch.
 */
interface ControlPlaneRuntime {
  readonly provider: ILLMProvider;
  readonly partitioner: PartitioningEngine;
  readonly batcher: BatchLLMParser;
}

export class LogParserPipeline {
  private readonly drain: DrainDataPlane;
  private readonly config: PipelineLayerConfig;
  private readonly llmProvider?: ILLMProvider;
  private readonly embeddingProvider?: IEmbeddingProvider;
  private readonly classifier: VariableTypeClassifier | undefined;
  private readonly modelRouter?: ModelRouter;

  // Control plane (wired when an LLM provider is present and enabled)
  private readonly accumulator?: MissAccumulator;
  private readonly sampler = new EntropyDppSampler();

  // Template memory and cost accounting
  /** Registry is the single authority for learned templates. */
  readonly registry = new TemplateRegistry();
  /** Trie cache kept for exact-token lookups and backwards compatibility. */
  private readonly cache = new AdaptiveTemplateCache();
  /** Exact per-call cost accounting. */
  readonly ledger: TokenLedger;
  private readonly budgetGuard: BudgetGuard;

  // SynLog refinement: track logs per drain cluster for refinement
  private readonly clusterLogs = new Map<number, string[]>();
  /** Canonical cluster id per aliased cluster id. */
  private readonly clusterAlias = new Map<number, number>();

  // Concurrency safety: serialize parse() calls through a promise chain
  private parseQueue: Promise<void> = Promise.resolve();

  // Stats
  private totalProcessed = 0;
  private drainHits = 0;
  private drainMisses = 0;
  private cacheHits = 0;
  private looseMatches = 0;
  private batches = 0;
  private budgetExhausted = 0;

  // Granularity calibration (HITL)
  private readonly calibrator = new GranularityCalibrator();

  // SynLogPlus-inspired template refiner (optional post-pass)
  private readonly synLogRefiner = new SynLogTemplateRefiner();

  private nextLogId = 0;

  constructor(pipelineConfig: LogParserPipelineConfig = {}) {
    this.llmProvider = pipelineConfig.llmProvider ?? pipelineConfig.localLlmProvider ?? undefined;
    this.embeddingProvider = pipelineConfig.embeddingProvider;

    if (pipelineConfig.modelRouter) {
      this.modelRouter = pipelineConfig.modelRouter;
    } else if (pipelineConfig.localLlmProvider && pipelineConfig.remoteLlmProvider) {
      this.modelRouter = new ModelRouter(
        pipelineConfig.localLlmProvider,
        pipelineConfig.remoteLlmProvider,
      );
    }

    this.classifier = pipelineConfig.classifier;
    this.config = mergeLayerConfig(pipelineConfig.layers ?? {});

    // Explicit `drain` config wins; otherwise the layer config is the source of
    // truth, so `layers.dataPlane.drain` is not a dead knob.
    const drainConfig: DrainDataPlaneConfig =
      pipelineConfig.drain ??
      (this.config.dataPlane.drain
        ? {
            engine: this.config.dataPlane.drain.engine as DrainDataPlaneConfig['engine'],
            simTh: this.config.dataPlane.drain.simTh,
            depth: this.config.dataPlane.drain.depth,
            maxChildren: this.config.dataPlane.drain.maxChildren,
            maxClusters: this.config.dataPlane.drain.maxClusters,
            extendedMasking: this.config.dataPlane.drain.extendedMasking,
          }
        : {});
    this.drain = new DrainDataPlane(drainConfig);

    this.ledger = new TokenLedger(pipelineConfig.ledgerCapacity ?? 1000, pipelineConfig.pricing);
    this.budgetGuard = new BudgetGuard(this.config.controlPlane.budget ?? {}, this.ledger);

    const provider = this.llmProvider;
    if (provider && this.config.controlPlane.enabled === true) {
      const partitioning = this.config.controlPlane.partitioning;
      const runtime: ControlPlaneRuntime = {
        provider,
        partitioner: new PartitioningEngine(this.embeddingProvider, {
          method: partitioning.method,
          epsilon: partitioning.dbscan.epsilon,
          minPoints: partitioning.dbscan.minPoints,
          keepNoiseAsSingletons: partitioning.keepNoiseAsSingletons,
        }),
        batcher: new BatchLLMParser(provider, this.ledger, {
          maxGroupsPerCall: this.config.controlPlane.batch.maxClustersPerCall,
          maxEstimatedTokensPerCall: this.config.controlPlane.batch.maxEstimatedTokensPerCall,
          selfReflectionIterations: this.config.controlPlane.selfReflection.maxIterations,
          disableSelfReflection: !this.config.controlPlane.selfReflection.enabled,
        }),
      };

      this.accumulator = new MissAccumulator(
        {
          maxSize: this.config.controlPlane.batch.maxSize,
          maxWaitMs: this.config.controlPlane.batch.maxWaitMs,
        },
        (batch) => this.processControlBatch(batch, runtime),
      );
    }
  }

  /** Parse a single log message. Synchronous for single-threaded use. */
  parse(logMessage: string): LogParseResult {
    return this.parseSync(logMessage);
  }

  /** Concurrency-safe parse via internal serialization promise chain. */
  async parseAsync(logMessage: string): Promise<LogParseResult> {
    return new Promise((resolve) => {
      this.parseQueue = this.parseQueue.then(() => {
        resolve(this.parseSync(logMessage));
      });
    });
  }

  /**
   * Queue a miss for the control plane.
   *
   * No budget check happens here on purpose: the guard is enforced once, at the
   * head of {@link processControlBatch}, before partitioning, embedding or any
   * provider call. Duplicating it here used to make the same refusal countable
   * twice (once per line, once per batch) and left the two miss paths behaving
   * differently.
   */
  private queueMiss(event: MissEvent): void {
    this.accumulator?.push(event);
  }

  /** Resolve a possibly aliased cluster id to its canonical form. */
  private canonicalId(clusterId: number): number {
    return this.clusterAlias.get(clusterId) ?? clusterId;
  }

  private parseSync(logMessage: string): LogParseResult {
    this.totalProcessed++;
    const logId = String(this.nextLogId++);

    // ── Data plane disabled: template memory is the only matcher ──
    if (!this.config.dataPlane.enabled) {
      const strict = this.registry.matchStrict(logMessage);
      if (strict) {
        this.cacheHits++;
        return {
          logId,
          template: strict.typedTemplate,
          abstractTemplate: strict.abstractTemplate,
          templateId: strict.clusterId,
          parameters: [],
          source: 'cache-hit',
        };
      }
      this.drainMisses++;
      this.queueMiss({
        logMessage,
        tokens: this.drain.tokenize(logMessage),
        timestamp: Date.now(),
      });
      return {
        logId,
        template: toAbstractTemplate(logMessage),
        abstractTemplate: toAbstractTemplate(logMessage),
        templateId: -1,
        parameters: [],
        source: 'drain-loose',
      };
    }

    const result = this.drain.train(logMessage);

    // Track log message for SynLog refinement per cluster
    const logs = this.clusterLogs.get(result.templateId);
    if (logs) logs.push(logMessage);
    else this.clusterLogs.set(result.templateId, [logMessage]);

    if (result.kind === 'match') {
      this.drainHits++;
      const canonical = this.canonicalId(result.templateId);
      const known = this.registry.getByClusterId(canonical);
      return {
        logId,
        template: known?.typedTemplate ?? result.template,
        abstractTemplate: toAbstractTemplate(known?.typedTemplate ?? result.template),
        templateId: canonical,
        parameters: result.parameters,
        source: 'drain-strict',
      };
    }

    this.drainMisses++;

    // Template memory is the authority. Drain can miss an event it has already
    // accepted when a template was widened by refinement or when the cluster was
    // evicted; the registry still knows it exactly, and an exact structural match
    // must never become an LLM call.
    const remembered = this.registry.matchStrict(logMessage);
    if (remembered) {
      this.cacheHits++;
      if (result.templateId !== remembered.clusterId) {
        this.clusterAlias.set(result.templateId, remembered.clusterId);
      }
      return {
        logId,
        template: remembered.typedTemplate,
        abstractTemplate: remembered.abstractTemplate,
        templateId: remembered.clusterId,
        parameters: result.parameters,
        source: 'cache-hit',
      };
    }

    // Loose tier: identical structure, different placeholder type. Adopting the
    // known template is cheaper than an LLM call and keeps the event identity.
    const adoptLoose = this.config.controlPlane.looseMatchPolicy === 'adopt';
    if (adoptLoose) {
      const loose = this.registry.matchLoose(logMessage);
      if (loose) {
        this.looseMatches++;
        this.clusterAlias.set(result.templateId, loose.clusterId);
        return {
          logId,
          template: loose.typedTemplate,
          abstractTemplate: loose.abstractTemplate,
          templateId: loose.clusterId,
          parameters: result.parameters,
          source: 'template-loose',
          confidence: 0.8,
        };
      }
    }

    this.queueMiss({
      logMessage,
      tokens: result.tokens,
      timestamp: Date.now(),
      clusterId: result.templateId,
    });

    return {
      logId,
      template: result.template,
      abstractTemplate: toAbstractTemplate(result.template),
      templateId: result.templateId,
      parameters: result.parameters,
      source: 'drain-loose',
    };
  }

  /** Parse a batch of log messages efficiently. Synchronous — uses internal serialization. */
  parseBatch(logs: readonly string[]): LogParseResult[] {
    return logs.map((log) => this.parseSync(log));
  }

  /** Inference mode: classify logs without modifying state. */
  match(logMessage: string): LogParseResult | null {
    const strict = this.registry.matchStrict(logMessage);
    if (strict) {
      return {
        logId: String(this.nextLogId++),
        template: strict.typedTemplate,
        abstractTemplate: strict.abstractTemplate,
        templateId: strict.clusterId,
        parameters: [],
        source: 'cache-hit',
      };
    }

    const match = this.drain.match(logMessage);
    if (!match) return null;
    const canonical = this.canonicalId(match.templateId);
    return {
      logId: String(this.nextLogId++),
      template: match.template,
      abstractTemplate: toAbstractTemplate(match.template),
      templateId: canonical,
      parameters: [],
      source: 'drain-strict',
    };
  }

  /**
   * Process a batch of miss events through the full control plane.
   *
   * Pipeline: strict-memory check → partition → information-aware sampling →
   * packed batch extraction → deterministic post-processing → write-through to
   * Drain + registry.
   */
  private async processControlBatch(
    batch: readonly MissEvent[],
    runtime: ControlPlaneRuntime,
  ): Promise<void> {
    this.batches++;

    const decision = this.budgetGuard.check(this.totalProcessed);
    if (!decision.allowed) {
      this.budgetExhausted++;
      return;
    }

    // Step 1: templates learned since the line was queued may already cover it.
    const cacheMisses: MissEvent[] = [];
    for (const event of batch) {
      if (this.registry.matchStrict(event.logMessage)) {
        this.cacheHits++;
        continue;
      }
      if (this.cache.get(event.tokens)) {
        this.cacheHits++;
        continue;
      }
      cacheMisses.push(event);
    }

    if (cacheMisses.length === 0) return;

    // Step 2: partition cache misses into clusters
    const partitions = await runtime.partitioner.partition(cacheMisses);
    if (partitions.length === 0) return;

    // Step 3: information-aware sampling per partition
    const sampleCount = this.config.controlPlane.sampling.samplesPerBatch;
    const groups: SampleGroup[] = [];
    const samplesByPartition = new Map<number, readonly string[]>();

    for (let index = 0; index < partitions.length; index++) {
      const partition = partitions[index]!;
      const messages = partition.map((event) => event.logMessage);
      const vectors = this.embeddingProvider
        ? (await this.embeddingProvider.embed(messages)).vectors.map((v) => Array.from(v))
        : undefined;
      const picks = this.sampler.select(
        messages,
        Math.min(sampleCount, messages.length),
        vectors,
        this.config.controlPlane.sampling.method,
      );
      const samples = picks.map((pick) => messages[pick.index]!);
      samplesByPartition.set(index, samples);
      groups.push({ partitionId: index, samples });
    }

    // Step 4: route to a model, then extract templates in as few calls as possible
    const allSamples = groups.flatMap((group) => group.samples);
    const provider = this.modelRouter?.select(allSamples) ?? runtime.provider;
    const batcher =
      provider === runtime.provider
        ? runtime.batcher
        : new BatchLLMParser(provider, this.ledger, {
            maxGroupsPerCall: this.config.controlPlane.batch.maxClustersPerCall,
            maxEstimatedTokensPerCall: this.config.controlPlane.batch.maxEstimatedTokensPerCall,
            selfReflectionIterations: this.config.controlPlane.selfReflection.maxIterations,
            disableSelfReflection: !this.config.controlPlane.selfReflection.enabled,
          });

    const outcomes = await batcher.parseGroups(groups, {
      batchId: `batch-${this.batches}`,
      modelId: provider.modelId,
    });

    // Step 5: deterministic correction, then write-through to Drain and memory
    for (let index = 0; index < outcomes.length; index++) {
      const outcome = outcomes[index]!;
      if (!outcome.template) continue;
      this.applyOutcome(outcome, samplesByPartition.get(index) ?? [], partitions[index]!);
    }
  }

  /** Correct, canonicalise and persist one extracted template. */
  private applyOutcome(
    outcome: GroupParseOutcome,
    samples: readonly string[],
    partition: readonly MissEvent[],
  ): void {
    const corrected = PostProcessor.correct(outcome.template, samples);
    if (!corrected.template) return;

    const tokens = this.drain.tokenize(corrected.template);
    if (tokens.length === 0) return;

    const decision = this.registry.decide(corrected.template);
    let canonicalClusterId: number;
    let typedTemplate: string;

    if (decision.action === 'merge') {
      // The extracted template refines a known event rather than creating a
      // second one: widen the existing template and reuse its event id.
      canonicalClusterId = decision.target.clusterId;
      typedTemplate = decision.merged;
      this.registry.register({
        clusterId: canonicalClusterId,
        typedTemplate,
        id: decision.target.id,
      });
      this.drain.retemplate(canonicalClusterId, this.drain.tokenize(typedTemplate));
    } else {
      typedTemplate = corrected.template;
      const representative = partition[0]!;
      const clusterId = representative.clusterId ?? -1;
      const retemplated = clusterId >= 0 ? this.drain.retemplate(clusterId, tokens) : false;

      canonicalClusterId = retemplated ? clusterId : this.drain.registerTemplate(tokens);
      this.registry.register({ clusterId: canonicalClusterId, typedTemplate });
    }

    this.cache.put({
      id: `llm-${canonicalClusterId}`,
      template: toAbstractTemplate(typedTemplate),
      tokens,
    });

    // Every cluster that produced this partition converges onto one event id so
    // that aggregation does not see one event split across several clusters.
    for (const event of partition) {
      const clusterId = event.clusterId;
      if (clusterId === undefined) continue;
      if (clusterId !== canonicalClusterId) this.clusterAlias.set(clusterId, canonicalClusterId);
      if (clusterId !== canonicalClusterId) this.drain.retemplate(clusterId, tokens);
    }
  }

  /** Flush any pending miss events in the accumulator. */
  async flush(): Promise<void> {
    await this.accumulator?.flush();
  }

  /**
   * Run SynLogPlus-inspired template refinement on all drain clusters.
   *
   * Applies the two-phase template refinement pipeline (regex anonymization
   * + cross-group constant verification) to every cluster with ≥4 samples.
   * Refined templates are written through to Drain and the registry.
   *
   * @returns Number of templates changed by refinement.
   */
  refineTemplates(): number {
    const refinementInputs: RefinementInput[] = [];
    const clusterIds: number[] = [];

    for (const [clusterId, logs] of this.clusterLogs) {
      if (logs.length < 4) continue;
      const drainTemplate = this.resolveClusterTemplate(clusterId, logs);
      if (!drainTemplate) continue;
      refinementInputs.push({ logs, drainTemplate });
      clusterIds.push(clusterId);
    }

    if (refinementInputs.length === 0) return 0;

    const results = this.synLogRefiner.refine(refinementInputs);
    let changedCount = 0;

    for (let index = 0; index < results.length; index++) {
      const result = results[index];
      const clusterId = clusterIds[index];
      if (!result || !result.changed || clusterId === undefined) continue;

      const tokens = this.drain.tokenize(result.refinedTemplate);
      if (tokens.length === 0) continue;
      if (this.drain.retemplate(clusterId, tokens)) {
        this.registry.register({
          clusterId,
          typedTemplate: result.refinedTemplate,
        });
        changedCount++;
      }
    }

    return changedCount;
  }

  /**
   * Resolve the current template string for a drain cluster ID.
   *
   * Drain is the authority; the observed-log fallback only runs when the cluster
   * has been evicted from the miner (bounded cluster counts), and it uses the
   * cluster's own first log so the template still describes this event.
   */
  private resolveClusterTemplate(clusterId: number, logs: readonly string[]): string | null {
    const cluster = this.drain.miner.drain.idToCluster.get(clusterId);
    if (cluster) return cluster.getTemplate();
    const match = this.drain.match(logs[0]!);
    return match?.template ?? null;
  }

  /** The configured LLM provider, if any. */
  get llm(): ILLMProvider | undefined {
    return this.llmProvider;
  }
  /** The configured embedding provider, if any. */
  get embedding(): IEmbeddingProvider | undefined {
    return this.embeddingProvider;
  }
  /** The configured variable type classifier. */
  get typeClassifier(): VariableTypeClassifier | undefined {
    return this.classifier;
  }
  /** The active pipeline configuration. */
  get layerConfig(): PipelineLayerConfig {
    return this.config;
  }

  /**
   * Calibrate granularity preference using Human-in-the-Loop samples.
   *
   * @param samples - Array of { log, expectedTemplate } pairs.
   */
  calibrateGranularity(
    samples: readonly { readonly log: string; readonly expectedTemplate: string }[],
  ): void {
    for (const s of samples) {
      this.calibrator.addSample(s.log, s.expectedTemplate);
    }
  }

  /** The current granularity calibration config, if calibrated. */
  get granularityConfig(): GranularityConfig | null {
    return this.calibrator.config;
  }

  /** Runtime statistics including per-model breakdown if ModelRouter is wired. */
  get stats(): PipelineStats {
    const totals = this.ledger.totals;
    return {
      totalProcessed: this.totalProcessed,
      drainHits: this.drainHits,
      drainMisses: this.drainMisses,
      cacheHits: this.cacheHits,
      looseMatches: this.looseMatches,
      llmCalls: totals.calls,
      llmTokensConsumed: totals.totalTokens,
      templateCount: this.registry.size > 0 ? this.registry.size : this.drain.templateCount,
      cacheHitRate: this.registry.size > 0 ? this.registry.hitRate : this.cache.hitRate,
      tokensPerThousandLines: this.ledger.tokensPerThousandLines(this.totalProcessed),
      costPerThousandLinesUsd: this.ledger.costPerThousandLines(this.totalProcessed),
      batches: this.batches,
      budgetExhausted: this.budgetExhausted,
      modelStats: totals.byModel.size > 0 ? new Map(totals.byModel) : undefined,
    };
  }

  // ============================================================
  // Persistence: save/load full pipeline state
  // ============================================================

  /** Serialize full pipeline state for persistence. */
  exportState(): Record<string, unknown> {
    return {
      version: '2.0.0',
      drainSnapshot: Array.from(this.drain.saveSnapshot()),
      registry: this.registry.templates.map((entry) => ({
        id: entry.id,
        clusterId: entry.clusterId,
        typedTemplate: entry.typedTemplate,
      })),
      ledger: this.ledger.toJSON(),
      totals: {
        totalProcessed: this.totalProcessed,
        drainHits: this.drainHits,
        drainMisses: this.drainMisses,
        cacheHits: this.cacheHits,
        looseMatches: this.looseMatches,
        batches: this.batches,
        budgetExhausted: this.budgetExhausted,
      },
      clusterAlias: [...this.clusterAlias.entries()],
      nextLogId: this.nextLogId,
    };
  }

  /** Export serializable pipeline state as a JSON string. */
  serializeState(): string {
    return JSON.stringify(this.exportState());
  }

  /**
   * Restore pipeline from a serialized state string.
   * Platform-agnostic — works in Node.js and Browser.
   */
  importState(json: string): void {
    const state = JSON.parse(json) as Record<string, unknown>;
    if (Array.isArray(state.drainSnapshot)) {
      this.drain.loadSnapshot(new Uint8Array(state.drainSnapshot as number[]));
    }

    const registry = state.registry as
      Array<{ id: string; clusterId: number; typedTemplate: string }> | undefined;
    if (Array.isArray(registry)) {
      for (const entry of registry) {
        this.registry.register({
          clusterId: entry.clusterId,
          typedTemplate: entry.typedTemplate,
          id: entry.id,
        });
      }
    }

    if (state.ledger && typeof state.ledger === 'object') {
      this.ledger.restore(state.ledger as Record<string, unknown>);
    }

    const totals = state.totals as Record<string, number> | undefined;
    if (totals) {
      this.totalProcessed = totals.totalProcessed ?? this.totalProcessed;
      this.drainHits = totals.drainHits ?? this.drainHits;
      this.drainMisses = totals.drainMisses ?? this.drainMisses;
      this.cacheHits = totals.cacheHits ?? this.cacheHits;
      this.looseMatches = totals.looseMatches ?? this.looseMatches;
      this.batches = totals.batches ?? this.batches;
      this.budgetExhausted = totals.budgetExhausted ?? this.budgetExhausted;
    }

    const alias = state.clusterAlias as Array<[number, number]> | undefined;
    if (Array.isArray(alias)) {
      for (const [from, to] of alias) this.clusterAlias.set(from, to);
    }

    if (typeof state.nextLogId === 'number') this.nextLogId = state.nextLogId;
  }

  /** Create a new pipeline from a serialized state string. */
  static deserialize(json: string, config?: LogParserPipelineConfig): LogParserPipeline {
    const pipeline = new LogParserPipeline(config);
    pipeline.importState(json);
    return pipeline;
  }
}
