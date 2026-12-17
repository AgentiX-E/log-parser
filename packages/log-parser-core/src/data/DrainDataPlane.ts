import {
  TemplateMiner,
  TemplateMinerConfig,
  LogCluster,
  Node,
  JaccardDrain,
  DEFAULT_MASKING_INSTRUCTIONS,
  type ExtractedParameter,
  type AbstractMaskingInstruction,
} from '@agentix-e/drain-ts';
import { ENHANCED_MASKING_INSTRUCTIONS } from '../masking/EnhancedMasking.js';
import { CloserAbsorptionNormalizer } from '../masking/CloserAbsorption.js';
import type { DrainResult, DrainMatch } from '../pipeline/types.js';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  PlaceholderLexicon,
} from '../templating/PlaceholderLexicon.js';
import { extractTokenParameters, isRegExpOverflowError } from '../templating/TokenTemplate.js';

/** Available Drain algorithm variants from drain-ts v1.1.0. */
export type DrainEngineType = 'Drain' | 'JaccardDrain';

/**
 * Configuration for the Drain data plane.
 *
 * Exposes drain-ts v1.1.0 capabilities: JaccardDrain engine selection,
 * extended masking presets, AEL-similarity cluster merging, and
 * adjacent-constant token fusion.
 */
export interface DrainDataPlaneConfig {
  /**
   * Whether a `>` with no opener inside its token is absorbed by the value it
   * follows. Default: true.
   *
   * `vCores:<NUM>>` becomes `vCores:<NUM>`, which is what the annotation writes.
   * Exposed so the rule can be ablated in CI instead of asserted in prose; measured
   * contribution is in `benchmark/results/annotation-conventions.md`.
   */
  readonly absorbClosingBracket?: boolean;

  /** Drain algorithm engine. Default: "Drain". */
  readonly engine?: DrainEngineType;
  /** Similarity threshold. Default: 0.7 (measured; see `defaultPipelineConfig`). */
  readonly simTh?: number;
  /** Parse tree depth (minimum 3). Default: 4. */
  readonly depth?: number;
  /** Max child nodes per tree level. Default: 100. */
  readonly maxChildren?: number;
  /** Max clusters (LRU eviction). null = unlimited. Default: null. */
  readonly maxClusters?: number | null;
  /**
   * Use the enhanced masking chain (PATH, IP, BLOCK_ID, UUID, EMAIL, HEX,
   * HOSTNAME, NUM).
   *
   * Default: true (measured; see `defaultPipelineConfig`). Ignored when
   * disableMasking is true. HOST_PORT and SYSLOG_NUM are *not* in the chain.
   */
  readonly extendedMasking?: boolean;
  /**
   * Disable ALL masking instructions. Used for datasets where masking
   * causes over-generalization (OpenStack, Proxifier per drain-ts benchmarks).
   * Default: false.
   */
  readonly disableMasking?: boolean;
  /**
   * Custom masking chain, installed instead of either preset.
   *
   * Order is part of the algorithm: instructions run sequentially, so a broad
   * rule placed before a specific one consumes that rule's input. When this is
   * provided, `extendedMasking` and `disableMasking` are ignored — there is
   * exactly one chain, and this is it. An empty array means "no masking" without
   * having to assert intent twice.
   *
   * The type is the abstract instruction, not the regex one, because drain-ts
   * supports masking strategies that are not regexes at all (a dictionary, a
   * lookup service, a model). Each instruction's `maskName` becomes part of the
   * placeholder vocabulary, so a custom strategy is recognisable downstream
   * without telling the compiler about it.
   */
  readonly maskingInstructions?: readonly AbstractMaskingInstruction[];
  /**
   * Enable AEL-style diff-ratio similarity for post-training cluster merge.
   * Default: false.
   */
  readonly enableAELSimilarity?: boolean;
  /**
   * Maximum diff ratio for AEL similarity comparison. Default: 0.35.
   */
  readonly maxDiffRatio?: number;
  /**
   * Enable adjacent constant token fusion via TokenNormalizer.
   * Default: false.
   */
  readonly enableAdjacentFusion?: boolean;
  /**
   * Enable param-count binning in the prefix tree root layer.
   *
   * Default: true. Measured over 16 corpora (macro, zero tokens, with the frame
   * enrichment on): GA 81.7 → 82.1, PA 66.6 → 67.1, FTA 67.9 → 68.6. Proxifier is
   * the largest single gain (+7.4pp FTA) and OpenStack the only loss (−0.9pp).
   */
  readonly enableParamBinning?: boolean;
  /**
   * Enable affix-preserving parameterization.
   * Tokens with common prefixes/suffixes keep those affixes (e.g., "bytes4096sent" → "bytes<*>sent").
   * Default: false.
   */
  readonly enableAffixPreserving?: boolean;
  /**
   * Configure the post-training cluster merge pipeline. Default: false.
   *
   * Configuring it does not merge anything by itself: drain-ts applies the merge
   * when {@link DrainDataPlane.mergeClusters} is called, and this pipeline never
   * calls it on its own. Measured over all 16 corpora the merge lowers FTA at
   * every threshold that merges anything, so the default path leaves it alone.
   */
  readonly enableClusterMerge?: boolean;
  /**
   * Cluster merge tolerance (0-1), used only by {@link mergeClusters}. Default: 0.4.
   */
  readonly clusterMergePercent?: number;
  /**
   * Extra delimiters for Drain tokenization (e.g., [","] for Proxifier).
   */
  readonly drainExtraDelimiters?: readonly string[];
  /**
   * Regex collapse patterns for token-level normalization before clustering.
   */
  readonly regexCollapsePatterns?: ReadonlyArray<{
    readonly regex: string;
    readonly replacement: string;
  }>;
  /**
   * Optional preprocessor function applied to every log message BEFORE
   * masking and Drain clustering.
   */
  readonly preprocessor?: (content: string) => string;
}

/**
 * The closer-absorption rule, instantiated once.
 *
 * A single instance is shared by the miner's normalizer pipeline and by
 * `maskedTokens`, because the two must agree token for token: `maskedTokens` is the
 * pipeline's view of a line, the tree is the miner's, and a rule applied to only one
 * of them makes event separation reason about text the clusters never saw.
 */
const CLOSER_ABSORPTION = new CloserAbsorptionNormalizer();

/**
 * Build a TemplateMinerConfig from DrainDataPlaneConfig.
 *
 * Maps high-level log-parser config options to drain-ts v1.1.0's
 * expanded configuration surface.
 */
function buildDrainConfig(config: DrainDataPlaneConfig): TemplateMinerConfig {
  // An explicit chain wins over the presets. Without this precedence the field
  // was silently ignored, which is worse than not having it: a caller could pass
  // a curated chain, measure no change, and conclude masking has no effect.
  const masking =
    config.maskingInstructions !== undefined
      ? [...config.maskingInstructions]
      : config.disableMasking
        ? []
        : config.extendedMasking
          ? ENHANCED_MASKING_INSTRUCTIONS
          : DEFAULT_MASKING_INSTRUCTIONS;

  return TemplateMinerConfig.from({
    simTh: config.simTh ?? 0.7,
    depth: config.depth ?? 4,
    maxChildren: config.maxChildren ?? 100,
    maxClusters: config.maxClusters ?? null,
    maskingInstructions: masking,
    tokenNormalizers: config.absorbClosingBracket === false ? [] : [CLOSER_ABSORPTION],
    engine: config.engine ?? 'Drain',
    drainExtraDelimiters: config.drainExtraDelimiters ?? [],
    enableAELSimilarity: config.enableAELSimilarity ?? false,
    maxDiffRatio: config.maxDiffRatio ?? 0.35,
    enableAdjacentFusion: config.enableAdjacentFusion ?? false,
    enableParamBinning: config.enableParamBinning ?? true,
    enableAffixPreserving: config.enableAffixPreserving ?? false,
    enableClusterMerge: config.enableClusterMerge ?? false,
    clusterMergePercent: config.clusterMergePercent ?? 0.4,
    regexCollapsePatterns: (config.regexCollapsePatterns ?? []).map((p) => ({
      regex: new RegExp(p.regex),
      replacement: p.replacement,
    })),
    preprocessor: config.preprocessor,
  });
}

/**
 * Data plane wrapping @agentix-e/drain-ts v1.1.0.
 *
 * Provides the primary log template mining capability. This is the
 * "always available" layer — zero LLM, zero network, zero external services.
 *
 * With drain-ts v1.1.0, supports:
 * - Engine selection: standard Drain or JaccardDrain
 * - Extended masking: PATH, HOST_PORT, BLOCK_ID, SYSLOG_NUM
 * - AEL-similarity cluster merging
 * - Adjacent-constant token fusion
 * - Affix-preserving parameterization
 * - Param-count binning
 */
export class DrainDataPlane {
  private _miner: TemplateMiner;
  private config: TemplateMinerConfig;
  private dataPlaneConfig: DrainDataPlaneConfig;

  constructor(config: DrainDataPlaneConfig = {}) {
    this.dataPlaneConfig = config;
    this.config = buildDrainConfig(config);
    this._miner = new TemplateMiner({ config: this.config });
  }

  /** The underlying drain-ts template miner. */
  get miner(): TemplateMiner {
    return this._miner;
  }

  /** Similarity threshold currently in force, including the default when unset. */
  get effectiveSimTh(): number {
    return this.dataPlaneConfig.simTh ?? 0.7;
  }

  /** Parse-tree depth currently in force, including the default when unset. */
  get effectiveDepth(): number {
    return this.dataPlaneConfig.depth ?? 4;
  }

  /**
   * Update the active Drain configuration.
   *
   * The previous implementation rebuilt the config object but never handed it to
   * the miner, so `updateConfig()` was a no-op — a fact that silently invalidated
   * every "runtime retuning" claim. The miner is now recreated with the *merged*
   * configuration and the existing clusters are replayed into it, so partial
   * updates do not reset unspecified fields to library defaults.
   */
  updateConfig(update: DrainDataPlaneConfig): void {
    const snapshot = this.saveSnapshot();
    this.dataPlaneConfig = { ...this.dataPlaneConfig, ...update };
    this.config = buildDrainConfig(this.dataPlaneConfig);
    this._miner = new TemplateMiner({ config: this.config });
    this.loadSnapshot(snapshot);
  }

  /**
   * The tokens this data plane clusters for a line, after masking.
   *
   * Distinct from {@link tokenize}, which stops before masking: a caller that wants
   * to reason about *observed values* at a template position has to see the same
   * text the cluster was built from, and that text is masked.
   */
  maskedTokens(content: string): string[] {
    const tokens = this.tokenize(this._miner.masker.mask(this.preprocess(content)));
    if (this.dataPlaneConfig.absorbClosingBracket === false) return tokens;
    return [...CLOSER_ABSORPTION.normalize(tokens, '<*>').tokens];
  }

  /** Current template tokens of a cluster, or `null` when it does not exist. */
  templateOf(clusterId: number): readonly string[] | null {
    return this._miner.drain.idToCluster.get(clusterId)?.logTemplateTokens ?? null;
  }

  /** Number of lines the cluster has absorbed. */
  clusterSize(clusterId: number): number {
    return this._miner.drain.idToCluster.get(clusterId)?.size ?? 0;
  }

  /**
   * Every cluster's template, tokenized.
   *
   * Built once per pass because the collision guard asks the same question of every
   * proposal, and rebuilding it per candidate turns a linear scan into a cubic one.
   */
  shapes(): { clusterId: number; tokens: readonly string[] }[] {
    return [...this._miner.drain.idToCluster.entries()].map(([clusterId, cluster]) => ({
      clusterId,
      tokens: cluster.logTemplateTokens,
    }));
  }

  /** Apply the log-preprocessor/tokenizer of the data plane to arbitrary text. */
  tokenize(content: string): string[] {
    return this._miner.drain.getContentAsTokens(content);
  }

  /**
   * Apply the configured preprocessor, without masking or tokenizing.
   *
   * Exposed because template memory has to match the text the templates were
   * built from: a caller that strips timestamps in `preprocessor` otherwise gets
   * a registry that compares a prefix-free template against a prefix-bearing line
   * and never matches.
   */
  preprocess(content: string): string {
    return this._miner.config.preprocessor?.(content) ?? content;
  }

  /**
   * The exact text this data plane clusters, as one normalised string.
   *
   * Preprocessor, then the tokenizer's own delimiter handling joined back with
   * single spaces. Two lines that differ only in delimiter style (`a,b` and
   * `a, b`) collapse to the same string here, which is what makes a compiled
   * template — a space-separated token sequence — comparable to a raw line.
   */
  normalize(content: string): string {
    return this.tokenize(this.preprocess(content)).join(' ');
  }

  /**
   * Placeholder vocabulary implied by the active masking chain.
   *
   * The chain is the authority on which typed placeholders exist, so a custom
   * chain automatically extends the lexicon. Names the project already knows keep
   * their validation pattern; new names accept any non-space run.
   */
  get placeholderLexicon(): PlaceholderLexicon {
    return DEFAULT_PLACEHOLDER_LEXICON.withNames(
      this._miner.config.maskingInstructions.map((instruction) => instruction.maskName),
    );
  }

  /**
   * Replace the template of an existing cluster in place.
   *
   * Used by the control plane after the LLM (or a refiner) improves a cluster's
   * template: keeping the cluster id means aggregation identities stay stable
   * and the prefix tree does not accumulate near-duplicate clusters.
   *
   * @returns false when the token count changed, which would break the tree's
   *   token-count layer; callers must then register a new cluster instead.
   */
  retemplate(clusterId: number, templateTokens: readonly string[]): boolean {
    const cluster = this._miner.drain.idToCluster.get(clusterId);
    if (!cluster) return false;
    if (cluster.logTemplateTokens.length !== templateTokens.length) return false;

    cluster.logTemplateTokens = [...templateTokens];
    this._miner.drain.addSeqToPrefixTree(this._miner.drain.rootNode, cluster);
    return true;
  }

  /** True when a cluster with this id exists. */
  hasCluster(clusterId: number): boolean {
    return this._miner.drain.idToCluster.has(clusterId);
  }

  /**
   * Training mode: cluster a log message, potentially creating or updating templates.
   */
  train(logMessage: string): DrainResult {
    const result = this.miner.addLogMessage(logMessage);
    const tokens = this.miner.drain.getContentAsTokens(logMessage);
    const params = this.toExtractedParams(
      this.extractParametersSafely(result.templateMined, logMessage),
    );

    return {
      kind: result.changeType === 'cluster_created' ? 'miss' : 'match',
      widened: result.changeType === 'cluster_template_changed',
      templateId: result.clusterId,
      template: result.templateMined,
      parameters: params,
      tokens,
    };
  }

  /**
   * Inference mode: classify a log message against existing clusters
   * WITHOUT modifying state.
   */
  match(logMessage: string): DrainMatch | null {
    const cluster = this.miner.match(logMessage, 'fallback');
    if (!cluster) return null;
    return {
      templateId: cluster.clusterId,
      template: cluster.getTemplate(),
    };
  }

  // ─── drain-ts v1.1.0 capabilities ───

  /**
   * Merge similar clusters after training completes.
   *
   * AEL calls this `reconcile`; drain-ts exposes it as an explicit step, so
   * `enableClusterMerge` alone is inert — nothing merges until this is called.
   * Nothing in this pipeline calls it: measured on all 16 Loghub-2.0 corpora at
   * `simTh` 0.8, macro FTA falls from 61.0 (no merge) to 60.3 / 58.9 / 56.7 / 50.0
   * at tolerance 0.1 / 0.2 / 0.3 / 0.5. It buys grouping (GA 80.6 → 84.6 at 0.1)
   * with a merge decision the evidence does not support, which is the same trade
   * that made whole-partition adoption lose accuracy.
   *
   * @returns Number of clusters merged.
   */
  mergeClusters(): number {
    return this.miner.mergeClusters();
  }

  /**
   * Pre-learn tokens from a training corpus.
   *
   * Feeds a batch of messages to TokenNormalizer pipeline for
   * pattern learning (e.g., AdjacentConstantFusion auto-detection).
   * Call this before parse() when using enableAdjacentFusion.
   */
  learnTokens(corpus: readonly string[]): void {
    this.miner.learnTokens(corpus);
  }

  /**
   * Get the underlying drain engine type.
   * Uses instanceof check against JaccardDrain for reliability.
   */
  get engineType(): DrainEngineType {
    return this.miner.drain instanceof JaccardDrain ? 'JaccardDrain' : 'Drain';
  }

  /** Total number of templates currently tracked. */
  get templateCount(): number {
    return this.miner.drain.idToCluster.size;
  }

  /** Total number of log messages processed. */
  get totalProcessed(): number {
    return this.miner.drain.getTotalClusterSize();
  }

  /**
   * Serialize the current Drain state to a byte buffer for persistence.
   */
  saveSnapshot(): Uint8Array {
    const clusters = Array.from(this.miner.drain.idToCluster.entries()).map(([id, c]) => ({
      cluster_id: id,
      log_template_tokens: [...c.logTemplateTokens],
      size: c.size,
    }));
    // The prefix tree is saved with the clusters because rebuilding it from the final
    // templates is lossy. drain-ts keys the root by `tokenCount#paramCount` of the
    // template *at insertion time*, and a cluster's template grows wildcards later
    // without moving the cluster to a new key; re-inserting the final template
    // computes a different key (`7#1` became `7#2` on Linux) so `match()` walked an
    // empty bucket and answered `null` for lines the live pipeline matched. The tree
    // is the only state that remembers the original path.
    const tree = serializePrefixTree(this.miner.drain.rootNode);
    return new TextEncoder().encode(JSON.stringify({ clusters, tree }));
  }

  /**
   * Restore Drain state from a previously saved snapshot.
   */
  loadSnapshot(data: Uint8Array): void {
    const raw = JSON.parse(new TextDecoder().decode(data));
    if (!raw.clusters || !Array.isArray(raw.clusters)) return;
    this.miner.drain.idToCluster.clear();
    // A snapshot replaces every cluster, so the prefix tree has to be rebuilt from
    // the snapshot alone: importing into a pipeline that already parsed lines left
    // the old tree entries in place beside the restored ones, and a lookup could
    // land on a cluster the snapshot no longer contains.
    this.miner.drain.rootNode.keyToChildNode.clear();
    this.miner.drain.rootNode.clusterIds = [];
    const restoredTree = parsePrefixTree(raw.tree);
    let maxId = 0;
    for (const c of raw.clusters) {
      const tokens: readonly string[] = Object.freeze([...c.log_template_tokens]);
      const cluster = new LogCluster(tokens, c.cluster_id);
      cluster.size = c.size;
      this.miner.drain.idToCluster.set(c.cluster_id, cluster);
      // Legacy snapshots carry no tree: rebuild it the old way.
      if (restoredTree === null) {
        this.miner.drain.addSeqToPrefixTree(this.miner.drain.rootNode, cluster);
      }
      if (c.cluster_id > maxId) maxId = c.cluster_id;
    }
    if (restoredTree !== null) copyPrefixTree(restoredTree, this.miner.drain.rootNode);
    this.miner.drain.clustersCounter = maxId;
  }

  /**
   * Register an externally-extracted template (e.g., from LLM) back into
   * the drain-ts prefix tree. Subsequent logs matching this template will
   * hit drain directly, avoiding redundant LLM calls.
   *
   * This is the critical "feedback loop" from control plane → data plane.
   */
  registerTemplate(templateTokens: readonly string[]): number {
    this.miner.drain.clustersCounter += 1;
    const clusterId = this.miner.drain.clustersCounter;
    const cluster = new LogCluster(templateTokens, clusterId);
    this.miner.drain.idToCluster.set(clusterId, cluster);
    this.miner.drain.addSeqToPrefixTree(this.miner.drain.rootNode, cluster);
    return clusterId;
  }

  /**
   * Create a DrainDataPlane from a previously saved snapshot.
   */
  static fromSnapshot(snapshot: Uint8Array, config?: DrainDataPlaneConfig): DrainDataPlane {
    const plane = new DrainDataPlane(config);
    plane.loadSnapshot(snapshot);
    return plane;
  }

  /**
   * Extract template parameters without letting the regex engine reject a huge line.
   *
   * drain-ts builds one anchored regex per template; on an oversized token or a line
   * with thousands of columns V8 throws `SyntaxError: Regular expression too large`
   * or `Stack overflow`. The template itself is already found by the token-based
   * miner, so the parameter list falls back to a token-aligned walk and the line is
   * still answered instead of crashing the pipeline.
   */
  private extractParametersSafely(
    template: string,
    logMessage: string,
  ): readonly ExtractedParameter[] {
    try {
      return this.miner.extractParameters(template, logMessage);
    } catch (error) {
      if (!isRegExpOverflowError(error)) throw error;
      const fallback = extractTokenParameters(
        template,
        this.tokenize(this.preprocess(logMessage)).join(' '),
        this.placeholderLexicon,
      );
      return fallback ?? [];
    }
  }

  private toExtractedParams(params: readonly ExtractedParameter[]): readonly {
    value: string;
    maskName: string;
  }[] {
    return params.map((p) => ({ value: p.value, maskName: p.maskName }));
  }
}

/** JSON form of one prefix-tree node (`keyToChildNode` + `clusterIds`). */
interface SerializedPrefixTree {
  readonly clusterIds: readonly number[];
  readonly children: ReadonlyArray<readonly [string, SerializedPrefixTree]>;
}

function serializePrefixTree(node: Node): SerializedPrefixTree {
  return {
    clusterIds: [...node.clusterIds],
    children: [...node.keyToChildNode.entries()].map(
      ([token, child]): [string, SerializedPrefixTree] => [token, serializePrefixTree(child)],
    ),
  };
}

/**
 * Parse a serialised tree into a fresh drain-ts `Node` tree, or `null` when the
 * shape is not a well-formed tree (a legacy or damaged snapshot falls back to
 * rebuilding from the clusters).
 */
function parsePrefixTree(raw: unknown): Node | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as { clusterIds?: unknown; children?: unknown };
  const ids = record.clusterIds;
  const children = record.children;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'number')) return null;
  if (!Array.isArray(children)) return null;

  const node = new Node();
  node.clusterIds = [...(ids as number[])];
  for (const entry of children) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [token, childRaw] = entry as [unknown, unknown];
    if (typeof token !== 'string') return null;
    const child = parsePrefixTree(childRaw);
    if (child === null) return null;
    node.keyToChildNode.set(token, child);
  }
  return node;
}

/** Copy a parsed tree onto the miner's root node (which is readonly but mutable inside). */
function copyPrefixTree(source: Node, target: Node): void {
  target.keyToChildNode.clear();
  target.clusterIds = [...source.clusterIds];
  for (const [token, child] of source.keyToChildNode) {
    const copy = new Node();
    copyPrefixTree(child, copy);
    target.keyToChildNode.set(token, copy);
  }
}
