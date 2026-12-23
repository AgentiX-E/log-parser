import type { VariableType } from '../classifier/VariableTypeClassifier.js';

/** What changed as a result of processing a log message through the data plane. */
export type DataPlaneChangeType = 'cluster_created' | 'cluster_template_changed' | 'none';

/** Result from the Drain data plane. */
export interface DrainResult {
  /** The kind of match result. */
  readonly kind: 'match' | 'miss';
  /**
   * The cluster's template had to change to admit this line.
   *
   * Distinct from {@link kind}: a widened cluster is still a match, so the parsed
   * template is the *new* one, and any structural index built from the previous
   * template is stale. `drain-ts` reports this as `cluster_template_changed`; without
   * it the two cases are indistinguishable and a cached shape silently keeps a
   * wildcard that no longer describes the cluster.
   */
  readonly widened: boolean;
  /** Cluster ID assigned to this log message. */
  readonly templateId: number;
  /** The current template string of the assigned cluster. */
  readonly template: string;
  /** Extracted parameter name-value pairs. */
  readonly parameters: readonly ExtractedParam[];
  /** Tokenized representation for downstream processing. */
  readonly tokens: readonly string[];
}

/** Result from drain-ts inference mode matching. */
export interface DrainMatch {
  readonly templateId: number;
  readonly template: string;
}

/** A single extracted parameter from a log message. */
export interface ExtractedParam {
  readonly value: string;
  /** Placeholder name the data plane masked this value with. */
  readonly maskName: string;
  /**
   * Heuristic type of the value, present only when a
   * {@link VariableTypeClassifier} was injected.
   *
   * Useful for a generic wildcard position, where `maskName` is `*` and says
   * nothing about the value.
   */
  readonly type?: VariableType;
}

/** A parsed log template stored in the cache. */
export interface LogTemplate {
  readonly id: string;
  readonly template: string;
  readonly tokens: readonly string[];
}

/**
 * How a log line was matched.
 *
 * - `drain-strict` — the prefix tree matched an existing cluster.
 * - `drain-loose` — a new cluster was created and the line is queued for semantic
 *   confirmation; the template shown is the provisional one.
 * - `drain-synlog` — the template came from SynLog-style refinement.
 * - `cache-hit` — an existing LLM-derived template matched structurally, so no
 *   LLM call was needed.
 * - `llm-extracted` — the template was produced by the LLM control plane.
 * - `template-loose` — structure matched an existing template but a placeholder
 *   type did not; adopted per `looseMatchPolicy`.
 * - `shape-recall` — a template in the data plane itself admits the line structurally,
 *   at a position Drain's matcher could not read (see `ShapeMemory`).
 */
export type ParseSource =
  | 'drain-strict'
  | 'drain-loose'
  | 'drain-synlog'
  | 'cache-hit'
  | 'template-loose'
  | 'shape-recall'
  | 'llm-extracted';

/** Final parsed log result returned to consumers. */
export interface LogParseResult {
  readonly logId: string;
  /** Template as produced by the engine; may contain typed placeholders (`<IP>`). */
  readonly template: string;
  /** Cluster / event identifier. Stable for the lifetime of the pipeline. */
  readonly templateId: number;
  /**
   * Abstract `<*>` form of {@link template}, i.e. every placeholder collapsed to
   * the wildcard. Use this for cross-tool comparison, Loghub scoring and
   * aggregation identities; use `template` when the placeholder type matters.
   */
  readonly abstractTemplate?: string;
  readonly parameters: readonly ExtractedParam[];
  readonly source: ParseSource;
  readonly confidence?: number;
}

/** How to partition cache misses before batching. */
export type PartitioningMethod = 'dbscan' | 'hierarchical' | 'single';

/** How to pick representative samples inside a partition. */
export type SamplingMethod = 'entropy-dpp' | 'dpp' | 'similar' | 'random';

/** What to do when a log structurally matches a known template but breaks a type. */
export type LooseMatchPolicy = 'adopt' | 'llm';

/** Hard LLM budget. Enforced before every round-trip. */
export interface PipelineBudget {
  /** Maximum cumulative tokens over the pipeline lifetime. */
  readonly maxTotalTokens?: number;
  /** Maximum number of LLM round-trips. */
  readonly maxCalls?: number;
  /** Maximum tokens per 1,000 processed lines. */
  readonly maxTokensPerThousandLines?: number;
}

/**
 * The same shape with every field optional, recursively.
 *
 * `Partial<T>` is one level deep, which is the wrong promise for a configuration
 * two levels tall: `{ dataPlane: { enabled: false } }` is a complete override for
 * a caller who wants one switch off, the runtime merges it deeply and has always
 * accepted it, and a shallow `Partial` rejected it at compile time. A type that
 * refuses what the code accepts is a documentation defect with a compiler
 * attached.
 *
 * Functions and arrays are left as they are: a tokenizer or a channel list is a
 * value, not a tree to merge.
 */
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepPartial<U>[]
    : T extends object
      ? { readonly [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/** Pipeline-layer configuration switches and hyperparameters. */
export interface PipelineLayerConfig {
  readonly dataPlane: {
    readonly enabled: boolean;
    /**
     * Keep the literal frame a wildcard would otherwise discard.
     *
     * Deterministic and free: it reads the members already recorded for a cluster
     * and rewrites `<*>` back into the frame every observation shares
     * (`rhost=<*>`, `(<*>)`, `<*>,`). Measured over 16 corpora with 32-member
     * evidence: PA 63.8 → 69.2, FTA 68.1 → 68.6, GA unchanged. Every proposal is
     * verified against the cluster's own members and against sibling events before
     * it is written, so a frame the evidence contradicts is refused.
     */
    readonly templateEnrichment: {
      readonly enabled: boolean;
      /**
       * Keep a bracket pair every member of a position shares around its value.
       *
       * `[LNKA]` and `[LNKB]` agree on both ends and disagree only inside them, so the ends
       * are the event's text and the inside is the value — the annotation writes `[<*>]`.
       * The masking chain cannot see this (it reads one line at a time), and one-sided
       * punctuation is a different, measured-negative claim; the ablation system
       * `engine-no-bracket-frame` is this switch off.
       */
      readonly bracketFrame: boolean;
    };
    /**
     * Restore the one literal that distinguishes two events sharing a cluster.
     *
     * A cluster is built by similarity, so statements that differ only in one literal
     * land in the same cluster and that literal is wildcarded. When the position is the
     * only one that varies and its values are unmasked literals from a small
     * vocabulary, the annotation keeps it and so does the template. Measured over 16
     * corpora: PA 74.4 → 78.1, FTA 69.0 → 71.2 (OpenStack FTA 67.5 → 92.0).
     *
     * `minority` is how many lines a *second* spelling needs before the position counts
     * as a vocabulary: one sighting is an outlier, three are a field. `structuralLiteral`
     * waives that floor down to two when the majority spelling is a literal another event
     * keeps at the same position — the log has already declared it structural text.
     * `alternativeText` asks whether an outlier's spelling is different text or the same
     * value masked two ways: `(uid=<NUM>)` against `LOGIN(uid=<NUM>)` is a second event,
     * while `rhost=<IP>` against `rhost=<HOSTNAME>` is one. All three are defaults; the
     * ablation systems in `benchmark/systems.ts` set them to their historical values.
     */
    readonly eventSeparation: {
      readonly enabled: boolean;
      readonly minority: number;
      readonly alternativeText: boolean;
      readonly structuralLiteral: boolean;
      /**
       * Keep a literal the majority spells when every other spelling is a value.
       *
       * Linux writes `tty=NODEVssh` on 117 lines and `tty=:0` on one: masking already read
       * the second as a value, so the two spellings differ in *kind* and the majority is
       * text the event keeps. `engine-no-witness` is this switch off.
       */
      readonly witnessLiteral: boolean;
      /**
       * Read a cluster's second closed vocabulary as text when every spelling is a name.
       *
       * `Task Transitioned from NEW to SCHEDULED` against `TaskAttempt … to UNASSIGNED`
       * is one cluster with two closed vocabularies, and the annotation keeps both.
       * Resolving the ambiguity needs an alphabet rather than a count: a word is a name
       * the event says, a number is a value. `engine-no-word-vocabulary` is this off.
       */
      readonly wordVocabulary: boolean;
      /**
       * Read a closed vocabulary of digit-bearing names as text below the minority floor.
       *
       * `ee0` / `alt0` / `scip0` are network interfaces HPC reports one event per; the
       * rare interface has two lines and the generic floor refuses it. A letter-led
       * identifier carrying a digit names an entity, while a quantity is digit-led and
       * keeps the floor. `engine-no-digit-vocabulary` is this off.
       */
      readonly digitVocabulary: boolean;
      /**
       * Read a keyed vocabulary as text when every spelling is a bracket frame.
       *
       * Mac writes `platformWoWEnable: WWEN[disable]` and `… WWEN[enable]`, and the
       * annotation keeps the frame literal. A keyed position is refused as a value unless
       * every spelling is a word followed by a `[`…`]` frame, which is the log saying the
       * field is a typed switch rather than an opaque value. `engine-no-keyed-bracket-frame`
       * is this off.
       */
      readonly keyedBracketFrame: boolean;
      /**
       * Split a two-member cluster whose only difference is one paired literal.
       *
       * A pair such as `Finished`/`Started` or `expand=true`/`expand=false` is two
       * events the annotation keeps apart, while a digit-bearing name or a value with
       * two skins stays one event. The test reads the spelling, not the counts.
       */
      readonly pairedLiteral: boolean;
    };
    /**
     * Merge the clusters one event was split into by rendered width.
     *
     * Drain groups by similarity over a fixed-width token vector, so a field the
     * annotation writes as one greedy wildcard — `0 bytes sent,` against
     * `1,024 bytes (1 KB) sent,` — becomes one cluster per width. This stage finds those
     * families, derives one `<+>` template for each, and aliases the family onto one
     * event. Measured over 16 corpora: GA 88.7 → 91.7, FTA 73.9 → 75.3, PA unchanged,
     * no corpus lower (Proxifier GA 3.9 → 51.2 on its own). Deterministic and free.
     */
    readonly spanCollapse: {
      readonly enabled: boolean;
      /**
       * Whether a span that holds nothing but values may collapse however wide it is.
       *
       * A list is the one span whose length the annotation never respects — HDFS writes
       * `to delete <*>` for one queued block and for ninety-nine — and a span with no word
       * in it has nothing the run ceiling protects. Measured over 16 corpora: GA and PA
       * unchanged, FTA 80.17 → 80.59, HDFS 93.33 → 100.0, no corpus lower.
       */
      readonly unboundedValueRun: boolean;
    };
    /**
     * Read a number followed by a unit as one value, when the unit varies.
     *
     * `5.2 KB` is what the field holds, and the annotation writes it as one wildcard that
     * keeps the comma — `(estimated size <*>, free <*>)`. The unit only proves it belongs
     * to the number when the cluster's members disagree about it: a unit every member
     * spells the same way is a literal the event keeps (OpenStack's `memory <*> MB`), and
     * reading it away costs 168 lines. Measured over 16 corpora: **GA 95.09 → 95.56, PA
     * 86.06 → 86.52, FTA 76.48 → 76.80**, fifteen corpora bit-identical and Spark — the
     * only corpus where a unit drifts — at GA 92.0 → 99.5, PA 88.1 → 95.5, FTA 61.5 →
     * 66.7. Deterministic and free.
     */
    readonly measuredUnits: { readonly enabled: boolean };
    /**
     * Merge the clusters one sentence was split into by a single one-off spelling.
     *
     * `removing chargen` and `removing daytime` are 0.5-similar, so Drain keeps them
     * apart; the annotation writes one `removing <*>` for both. Nothing in a
     * fixed-width similarity threshold can join them — three tokens of four differ
     * whenever the field is a single word — so the merge has to be made where the
     * evidence is: a position whose **every** spelling is a one- or two-line cluster
     * is a field the masking chain missed, not a group boundary.
     *
     * The gates are measured, not assumed (see {@link LogParserPipeline.generalizeSiblings}):
     * a spelling with three lines is a group the annotation may keep, and the first
     * token of a line names the program, so it is an identity rather than a field.
     * Deterministic and free.
     */
    readonly siblingVocabulary: { readonly enabled: boolean };
    /**
     * Read a position two members spell differently as a value.
     *
     * A cluster is built by similarity, so a line can join a template whose literal at
     * one position is another spelling — `MB` against `GB`, `BlockManagerMasterEndpoint:`
     * against `storage.BlockManagerMasterEndpoint:`. The line is a member from that
     * moment, and every tier then refuses it: on the full Spark log **33,947 lines** are
     * answered `null` by the pipeline that parsed them.
     *
     * The repair is not a new cluster — the member is already in this one, so the claim
     * the template makes about its own members is what is wrong. A literal the members
     * contradict is read as a value, and the spelling is *claimed* so each line still
     * renders its own text (`specialize`), which is the same licence the discriminator
     * stage already uses.
     *
     * Shipped **off**: the repairs are honest and they cost the benchmark 5.4pp of GA,
     * 4.5pp of PA and 1.2pp of FTA, because rewriting a cluster's template resegments the
     * corpus through the data plane's prefix tree. `engine+literal-variance` is the one
     * ablation that adds a mechanism rather than removing one, and it keeps the price a
     * measurement in CI; doc 47 records why the fix belongs upstream.
     *
     * `quorum` is how many members must dissent before a position stops being literal:
     * one sighting is a line that may be corrupt, two are a field.
     */
    readonly literalVariance: { readonly enabled: boolean; readonly quorum: number };
    readonly drain: {
      readonly engine: string;
      readonly simTh: number;
      readonly depth: number;
      readonly maxChildren: number;
      readonly maxClusters: number | null;
      readonly extendedMasking: boolean;
      readonly enableParamBinning: boolean;
    };
  };
  readonly controlPlane: {
    /** Master switch. When false the control plane never calls an LLM. */
    readonly enabled: boolean;
    readonly batch: {
      readonly maxSize: number;
      readonly maxWaitMs: number;
      /** Maximum partitions packed into one LLM round-trip. */
      readonly maxClustersPerCall: number;
      /** Maximum estimated prompt tokens per round-trip. */
      readonly maxEstimatedTokensPerCall: number;
    };
    readonly partitioning: {
      readonly method: PartitioningMethod;
      readonly dbscan: {
        readonly epsilon: number;
        readonly minPoints: number;
      };
      /** Keep singleton (noise) points as their own group instead of dropping them. */
      readonly keepNoiseAsSingletons: boolean;
    };
    readonly sampling: {
      readonly method: SamplingMethod;
      readonly samplesPerBatch: number;
    };
    readonly selfReflection: {
      readonly enabled: boolean;
      readonly maxIterations: number;
    };
    /** Behaviour when only the loose tier matches. Default `adopt`. */
    readonly looseMatchPolicy: LooseMatchPolicy;
    /**
     * May a sampled answer narrow a template when its evidence is the whole cluster?
     *
     * A bounded sample can prove a literal *appears* and never that it *always*
     * appears, which is why adoption normally only widens. Complete evidence proves
     * the literal is constant across the cluster's current lines, but not that the
     * position is semantic text: a real model given Spark's `attempt_<NUM>_…: Committed`
     * narrows `<COMPOSITE_ID>: Committed` to the structured literal and costs 2.15pp
     * macro FTA (81.91 → 79.76) across nine corpora. The oracle ceiling gains +1.51pp
     * because the annotation is ground truth; a model answer is not, so the shipped
     * default is **off** and the switch exists to price the experiment.
     */
    readonly narrowOnCompleteEvidence: boolean;
    /**
     * A lowercase word followed by digits (`eth1`, `sda1`, `vesafb0`) names an
     * instance, not a value.
     *
     * The literal gate licenses erasing any digit-bearing literal because the masking
     * chain declines some numbers it cannot type (`v2.`, `16K`). That licence also
     * covered device and interface names, and a real model erased `via eth1` to
     * `via <*>` on Thunderbird's DHCP rows. Numbered names stay literal unless the
     * masking chain itself read them as a value. Off only for the ablation.
     */
    readonly numberedNamesAreLiterals: boolean;
    /** Optional hard budget for LLM spend. */
    readonly budget?: PipelineBudget;
  };
  readonly tokenization: {
    /**
     * Segment each line with the language-aware tokenizer instead of splitting on
     * whitespace.
     *
     * Off by default, because every published number is a whitespace-split run and
     * because detection costs a `franc-min` pass per line. Turn it on for text that
     * is not space-separated — Chinese and Japanese do not put spaces between words,
     * so a whitespace split produces one token per line and no template at all.
     */
    readonly languageDetection: boolean;
    /** Language assumed when detection is off or inconclusive. */
    readonly fallbackLanguage: string;
  };
}

/** Runtime statistics collected during pipeline execution. */
export interface PipelineStats {
  readonly totalProcessed: number;
  readonly drainHits: number;
  readonly drainMisses: number;
  readonly cacheHits: number;
  /** Lines adopted through the loose tier (structure matched, type did not). */
  readonly looseMatches: number;
  readonly llmCalls: number;
  readonly llmTokensConsumed: number;
  readonly templateCount: number;
  readonly cacheHitRate: number;
  /** Tokens consumed per 1,000 processed lines. */
  readonly tokensPerThousandLines: number;
  /** Estimated USD cost per 1,000 processed lines, or null when unpriced. */
  readonly costPerThousandLinesUsd: number | null;
  /** LLM batches processed. */
  readonly batches: number;
  /**
   * Provider calls that threw, each of which kept the deterministic template.
   *
   * A failed call leaves the cluster as Drain built it — the right product
   * behaviour, but indistinguishable from "there were no misses" in tokens and
   * batches alone. A benchmark can therefore refuse a hybrid row whose provider
   * rejected every call instead of publishing a zero-token row equal to the engine.
   */
  readonly providerErrors: number;
  /** Number of LLM attempts suppressed by the budget guard. */
  readonly budgetExhausted: number;
  /** Clusters a model answer was written into after passing the adoption rule. */
  readonly adoptedClusters: number;
  /** Clusters a model answer did not account for, and therefore left untouched. */
  readonly refusedClusters: number;
  /** Clusters whose wildcard was completed with the literal frame their members share. */
  readonly frameEnriched: number;
  /** Frame proposals refused because a member or a sibling event contradicted them. */
  readonly frameRefused: number;
  /**
   * Clusters whose one varying literal was restored per line, so one template stops
   * describing two events. Set by `consolidate()`.
   */
  readonly eventsSeparated: number;
  /**
   * Clusters folded into a collapsed event — one event the engine had split by rendered
   * width. Set by the span-collapse stage.
   */
  readonly spansCollapsed: number;
  /** Events the span-collapse stage merged out of several clusters. */
  readonly spanFamilies: number;
  /** Families the sibling-vocabulary stage read as one event. */
  readonly siblingFamilies: number;
  /** Clusters the sibling-vocabulary stage folded into another spelling. */
  readonly siblingTemplatesMerged: number;
  /** Clusters whose template stopped denying its own members (literal variance). */
  readonly literalWidened: number;
  /** Per-model statistics when a router or several models are in play. */
  readonly modelStats?: ReadonlyMap<string, { calls: number; tokens: number }>;
}

/** Partial config applying defaults for all unspecified fields. */
export function defaultPipelineConfig(): PipelineLayerConfig {
  return {
    dataPlane: {
      enabled: true,
      // On by default: the frame a wildcard discards is literal text the event
      // keeps, so leaving it off ships a template that is knowingly wrong at a
      // position the engine had the evidence to get right.
      templateEnrichment: { enabled: true, bracketFrame: true },
      eventSeparation: {
        enabled: true,
        minority: 3,
        alternativeText: true,
        structuralLiteral: true,
        witnessLiteral: true,
        wordVocabulary: true,
        digitVocabulary: true,
        keyedBracketFrame: true,
        pairedLiteral: true,
      },
      // On by default: without it an event the annotation writes with one greedy
      // wildcard is split once per rendered width, and grouping accuracy — the metric the
      // published leaderboard ranks on — is what pays. Measured: no corpus lower.
      spanCollapse: { enabled: true, unboundedValueRun: true },
      // On by default: a quantity the members spell with different units is one value,
      // and no corpus pays for it — the licence requires the variation.
      measuredUnits: { enabled: true },
      // On by default: measured over 16 corpora at GA +0.05pp, PA +0.05pp, FTA +0.42pp,
      // with no corpus lower — the gates are all one-sided (see the stage's header).
      siblingVocabulary: { enabled: true },
      // OFF by default, and the reason is measured rather than assumed: reading the
      // divergent position as a value repairs every line the template denied (Spark's
      // 7,244 unmatched lines in the first 300,000 read 0), and costs the benchmark
      // 5.4pp of GA, 4.5pp of PA and 1.2pp of FTA — the stage rewrites a cluster's
      // template, and the rewrites resegment the corpus. A truth gain that buys a
      // grouping loss is not a trade this engine makes; the repair belongs at insert
      // time, where the line is placed in the first place (doc 47).
      literalVariance: { enabled: false, quorum: 2 },
      drain: {
        engine: 'Drain',
        // Measured over all 16 Loghub-2.0 corpora (macro FTA): 0.4 → 61.8,
        // 0.5 → 61.9, 0.6 → 63.0, 0.7 → 64.8, 0.75 → 64.7, 0.8 → 65.2, 0.85 → 63.1.
        // 0.8 remains a knife edge — OpenSSH holds 60.0 up to 0.80 and collapses to
        // 21.8 at 0.85 — so the default takes the broad gain at 0.7 and leaves a
        // 0.4pp peak that only exists at one corpus set's exact boundary alone.
        simTh: 0.7,
        depth: 4,
        maxChildren: 100,
        maxClusters: null,
        // On by default: every published number is produced with the enhanced
        // chain, and shipping the weaker one made the product score ~35pp of FTA
        // below its own benchmark. A default that does not match the measurement
        // is a discrepancy waiting to be discovered by a user.
        extendedMasking: true,
        // Param-count binning in the prefix tree's root layer. Measured +0.7pp
        // macro FTA on its own (Proxifier +7.4, OpenStack −0.9) and +0.7pp on top
        // of frame enrichment (68.1 → 68.6).
        enableParamBinning: true,
      },
    },
    controlPlane: {
      // Enabled by default only has an effect when an LLM provider is injected;
      // without one there is nothing to call, and the pipeline stays at zero cost.
      enabled: true,
      batch: {
        maxSize: 50,
        maxWaitMs: 5000,
        maxClustersPerCall: 8,
        maxEstimatedTokensPerCall: 6000,
      },
      partitioning: {
        method: 'dbscan',
        dbscan: { epsilon: 0.5, minPoints: 3 },
        keepNoiseAsSingletons: true,
      },
      sampling: { method: 'entropy-dpp', samplesPerBatch: 5 },
      selfReflection: { enabled: true, maxIterations: 3 },
      looseMatchPolicy: 'adopt',
      narrowOnCompleteEvidence: false,
      numberedNamesAreLiterals: true,
    },
    // Off, and it was documented as on while nothing read it. A knob that changes
    // nothing is worse than no knob: a CJK user turns it on, sees no change, and
    // concludes the engine cannot segment their text.
    tokenization: { languageDetection: false, fallbackLanguage: 'en' },
  };
}
