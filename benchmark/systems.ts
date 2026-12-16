/**
 * Systems under test.
 *
 * Each system is an adapter, not an algorithm: the runner only needs
 * `lines -> abstract templates`. Keeping the adapters thin is what makes the
 * comparison fair — every system is scored by the same metric implementation over
 * the same input, and the only difference is how the templates are produced.
 *
 * Systems, from cheapest to most expensive:
 *
 * | id                | model calls              | what it proves                    |
 * |-------------------|--------------------------|-----------------------------------|
 * | `drain-ts-default`| none                     | the zero-config baseline          |
 * | `engine`          | none                     | tuned deterministic data plane    |
 * | `engine+llm`      | miss resolution           | the hybrid engine                 |
 *
 * Ablations of `engine+llm` switch off exactly one mechanism each so that the
 * contribution of that mechanism is measurable rather than asserted. A mechanism
 * whose ablation shows no contribution is deleted, not kept: an earlier
 * regex-based refinement stage measured exactly zero on all 16 corpora and was
 * removed rather than documented as a feature.
 */

import {
  LogParserPipeline,
  defaultPipelineConfig,
  toAbstractTemplate,
  type BenchmarkCorpus,
  type BenchmarkSystem,
  type DrainDataPlaneConfig,
  type ILLMProvider,
  type LogParseResult,
  type ParseRunResult,
  type PipelineBudget,
  type RunUsage,
  controlPlaneLayers,
  DEFAULT_TUNING,
  ENHANCED_MASKING_INSTRUCTIONS,
  PRE_NAMESPACE_INSTRUCTIONS,
  FULL_SWITCHES,
  type ControlSwitches,
  type ControlTuning,
} from '@agentix-e/log-parser-core';
import { OracleProvider } from './oracle.js';
import {
  DEFAULT_MASKING_INSTRUCTIONS,
  TemplateMiner,
  TemplateMinerConfig,
} from '@agentix-e/drain-ts';

/** Per-dataset Drain tuning, kept verbatim from the published benchmark runs. */
export interface DrainTuning {
  readonly disableMasking?: boolean;
  readonly extraDelimiters?: readonly string[];
  readonly adjacentFusion?: boolean;
  readonly aelSimilarity?: boolean;
  readonly clusterMerge?: boolean;
  readonly clusterMergePercent?: number;
  readonly maxDiffRatio?: number;
  readonly simTh?: number;
  readonly regexCollapse?: ReadonlyArray<{
    readonly regex: string;
    readonly replacement: string;
  }>;
}

/**
 * Per-dataset Drain tuning.
 *
 * Empty on purpose. The previous table disabled masking for OpenStack and
 * Proxifier and added `,` as a delimiter for Proxifier; measured with conformant
 * metrics those settings *cost* accuracy rather than gaining it:
 *
 * | dataset   | setting            | GA    | PA    | FTA   |
 * |-----------|--------------------|-------|-------|-------|
 * | OpenStack | masking disabled   | 29.8% |  1.1% |  1.7% |
 * | OpenStack | masking enabled    | 30.1% | 23.2% | 47.1% |
 * | Proxifier | masking disabled…  |  2.5% |  0.0% |  0.0% |
 * | Proxifier | masking enabled    |  3.9% | 50.8% | 37.5% |
 *
 * They were originally tuned against an evaluator that tolerated partial group
 * overlaps, which let a wrong template look right. The mechanism is kept so that
 * a future, *measured* exception can be expressed without touching the runner.
 */
export const DRAIN_TUNING: Readonly<Record<string, DrainTuning>> = {};

/**
 * Global similarity threshold.
 *
 * Measured over all 16 corpora with the conformant metrics and the enhanced
 * masking chain (macro FTA):
 *
 * | simTh | 0.60 | 0.70 | 0.75 | 0.80 | 0.85 | 0.90 |
 * |-------|------|------|------|------|------|------|
 * | FTA   | 63.0 | 64.8 | 64.7 | 65.2 | 63.1 | 61.6 |
 *
 * A higher threshold means *less* merging, and over-merging is the dominant error
 * mode. 0.8 measures highest but is a knife edge: OpenSSH scores 60.0 up to 0.80
 * and 21.8 at 0.85, because five clusters merge into one. 0.7 gives up only 0.4pp of it on a
 * flat neighbourhood (0.70 → 0.75 differ by 0.1pp), so it is the default — a peak that depends on being exactly right is not a default, it is a
 * fit to this corpus set.
 */
export const DEFAULT_SIM_TH = 0.7;

/** Build the Drain configuration for one dataset. */
export function drainConfigFor(
  dataset: string,
  tuning = DRAIN_TUNING[dataset],
): DrainDataPlaneConfig {
  return {
    simTh: tuning?.simTh ?? DEFAULT_SIM_TH,
    depth: 4,
    maxChildren: 100,
    disableMasking: tuning?.disableMasking ?? false,
    extendedMasking: !(tuning?.disableMasking ?? false),
    drainExtraDelimiters: tuning?.extraDelimiters,
    enableAdjacentFusion: tuning?.adjacentFusion,
    // Explicit rather than inherited: the published number is produced with it, and
    // a benchmark that silently follows a library default cannot be reproduced when
    // the default changes. Measured +0.7pp macro FTA (Proxifier +7.4, OpenStack −0.9).
    enableParamBinning: true,
    enableAELSimilarity: tuning?.aelSimilarity,
    enableClusterMerge: tuning?.clusterMerge,
    clusterMergePercent: tuning?.clusterMergePercent,
    maxDiffRatio: tuning?.maxDiffRatio,
    regexCollapsePatterns: tuning?.regexCollapse,
  };
}

/** One mechanism that an ablation can switch off. */
export type AblatedFeature = 'partitioning' | 'sampling' | 'self-reflection';

/** Turn one mechanism off, leaving the rest untouched. */
export function ablate(
  feature: AblatedFeature,
  base: ControlSwitches = FULL_SWITCHES,
): ControlSwitches {
  switch (feature) {
    case 'partitioning':
      return { ...base, partitioningMethod: 'single' };
    case 'sampling':
      return { ...base, samplingMethod: 'random' };
    case 'self-reflection':
      return { ...base, selfReflection: false };
  }
}

/** Options shared by every system factory. */
export interface SystemOptions {
  /** Provider used by the hybrid systems; without one they degrade to `engine`. */
  readonly provider?: ILLMProvider;
  /**
   * Dedicated provider for self-reflection repairs only (LibreLog RQ6). When set,
   * the cheap primary extracts and this stronger, more expensive model is spent
   * only on groups that failed verification. Omitted = the primary is reused for
   * repairs, preserving the shipped default. Independent of `provider`, so a
   * paid run can price extraction and repair at their separate model rates.
   */
  readonly reflectionProvider?: ILLMProvider;
  /**
   * Provider built per corpus, for a system whose answers depend on the corpus.
   *
   * Only the oracle uses it, and it is an option rather than a second system
   * constructor so that the oracle run and the hybrid run differ in the words the
   * model says and in nothing else.
   */
  readonly providerFor?: (corpus: BenchmarkCorpus) => ILLMProvider;
  /** Hard spend ceiling per dataset, applied to the control plane. */
  readonly budget?: PipelineBudget;
  /** Turn complete-evidence narrowing off (ablation). */
  readonly narrowOnCompleteEvidence?: boolean;
  /**
   * Turn numbered-name literals off (ablation): a lowercase word followed by digits
   * (`eth1`, `sda1`) returns to the digit licence and may be erased by a model answer.
   */
  readonly numberedNamesAreLiterals?: boolean;
  /**
   * Whether the deterministic data plane collapses spans.
   *
   * Only the ablation sets this to `false`. It is an option rather than a separate
   * pipeline entry point so that the ablated run differs from the measured one in exactly
   * one switch, which is the whole claim an ablation makes.
   */
  readonly spanCollapse?: boolean;
  /**
   * Whether a position a cluster's own members spell differently is read as a value.
   *
   * Only the ablation sets this to `false`. The stage repairs templates that deny their
   * own members, which is invisible on a 2,000-line slice and 33,947 lines on the full
   * Spark log, so the switch is what prices the mechanism at both scales.
   */
  readonly widenLiterals?: boolean;
  /**
   * Whether a `>` with no opener inside its token is absorbed by the value it follows.
   *
   * Only the ablation sets this to `false`; see `benchmark/results/annotation-conventions.md`.
   */
  readonly absorbClosingBracket?: boolean;
  /**
   * Whether the selector index of an Objective-C method signature is a value.
   *
   * Only the ablation sets this to `false`: without it `__73-[…]` stays `__<*>-[…]`.
   */
  readonly objcSelector?: boolean;
  /**
   * Whether the qualifier of a `Qualifier::name` pair is a value.
   *
   * Only the ablation sets this to `false`: without it Mac keeps
   * `AirPort_Brcm43xx::powerChange` where the annotation masks the qualifier.
   */
  readonly qualifier?: boolean;
  /**
   * Whether a date written in words is one value.
   *
   * Only the ablation sets this to `false`: the rule is neutral on all sixteen 2,000-line
   * corpora and collapses eighty-four spellings of one event into one on a full Apache
   * error log, so the switch is what proves both halves.
   */
  readonly alphaDate?: boolean;
  /**
   * Whether the name before a call is read as a value.
   *
   * Covers the four changes that make up that reading: `BUNDLE_CALL`, `GENERIC_CALL`, the
   * `jvm` kind in `COMPOSITE_ID` and the source-extension guard in `HOSTNAME`. Only the
   * ablation sets this to `false`, which installs the chain as it stood before the
   * reading; see `benchmark/results/annotation-conventions.md`.
   */
  readonly valueNamespaces?: boolean;
  /**
   * Whether a span that holds only values may collapse however wide it is.
   *
   * Only the ablation sets this to `false`: a list is the one span whose length the
   * annotation never respects (HDFS writes `to delete <*>` for one queued block and for
   * ninety-nine), so the switch is what prices that reading.
   */
  readonly valueRunUnbounded?: boolean;
  /**
   * Event separation's evidence policy.
   *
   * `minority` is how many lines a second spelling needs before the position counts as
   * a vocabulary, and `alternativeText` asks whether an outlier's spelling is different
   * text or the same value masked two ways. Both have defaults; the ablation systems
   * below set them to their historical values so the rules stay priced.
   */
  readonly eventSeparation?: {
    readonly minority?: number;
    readonly alternativeText?: boolean;
    readonly structuralLiteral?: boolean;
    readonly witnessLiteral?: boolean;
    readonly wordVocabulary?: boolean;
    readonly digitVocabulary?: boolean;
    readonly keyedBracketFrame?: boolean;
  };
  /**
   * Whether a quantity's unit is read as part of its value.
   *
   * Only the ablation sets this to `false`: how the masking chain tokenises `5.2 KB` is
   * the one switch in this round that changes what a cluster *is*, and its price is
   * measured against the cluster evidence that licenses it.
   */
  readonly measuredUnits?: boolean;
  /**
   * Whether a family of one-off spellings is read as one event.
   *
   * Only the ablation sets this to `false`: the stage merges templates by evidence about
   * how many lines each spelling has, so its price is measured against the merge.
   */
  readonly siblingVocabulary?: boolean;
  /**
   * Whether a bracket pair is kept around a value no marker isolated.
   *
   * Only the ablation sets this to `false`: `[<*>]` is recovered from the disagreement
   * between a cluster's own members, and the switch is what keeps that a measurement.
   */
  readonly bracketFrame?: boolean;
}

/** Token and call accounting for one corpus run. */
function usageOf(pipeline: LogParserPipeline, exactCost = false): RunUsage {
  const stats = pipeline.stats;
  const usage: RunUsage = { totalTokens: stats.llmTokensConsumed, llmCalls: stats.llmCalls };
  // A single-model run is priced from `model` as before (bit-identical). A
  // two-model run (cheap extractor + strong reflector) already has an exact
  // per-model price in the ledger; passing it avoids labelling reasoner tokens
  // at the chat rate or publishing an unpriced row.
  if (exactCost) {
    const usd = pipeline.ledger.estimatedCostUsd();
    if (usd !== null) return { ...usage, exactUsd: usd };
  }
  return usage;
}

/** Abstract form of a parse result, falling back to the typed template. */
export function abstractOf(result: LogParseResult): string {
  return result.abstractTemplate ?? toAbstractTemplate(result.template);
}

/** The zero-config drain-ts baseline. */
export function drainTsDefaultSystem(): BenchmarkSystem {
  return {
    id: 'drain-ts-default',
    label: 'drain-ts (defaults)',
    family: 'deterministic',
    run(corpus: BenchmarkCorpus): ParseRunResult {
      const miner = new TemplateMiner({
        config: TemplateMinerConfig.from({
          simTh: 0.4,
          depth: 4,
          maxChildren: 100,
          maskingInstructions: DEFAULT_MASKING_INSTRUCTIONS,
        }),
      });

      const templates: string[] = [];
      for (const line of corpus.lines) {
        templates.push(toAbstractTemplate(miner.addLogMessage(line).templateMined));
      }
      return { templates };
    },
  };
}

/**
 * Re-match every line after the pipeline has finished learning.
 *
 * This is the product's steady state: a template table that has been refined by
 * the control plane, queried in inference mode. Scoring the first-pass output
 * instead would measure the engine mid-flight and understate what a user gets.
 */
function rematch(pipeline: LogParserPipeline, corpus: BenchmarkCorpus): string[] {
  return corpus.lines.map((line) => {
    const matched = pipeline.match(line);
    if (matched) return abstractOf(matched);
    return abstractOf(pipeline.parse(line));
  });
}

/** A pipeline system with per-mechanism switches. */
export function engineSystem(
  id: string,
  label: string,
  family: BenchmarkSystem['family'],
  switches: ControlSwitches,
  options: SystemOptions = {},
  tuning: ControlTuning = DEFAULT_TUNING,
): BenchmarkSystem {
  // With a dedicated reflector the system uses two models. Keep both in the
  // label so a published row cannot claim one price for another model's tokens:
  // the ledger attributes repair tokens to the reflector's modelId, and the
  // label names it alongside the extractor's.
  const model =
    options.reflectionProvider && options.provider
      ? `${options.provider.modelId}+reflect:${options.reflectionProvider.modelId}`
      : (options.provider?.modelId ?? (options.providerFor ? 'oracle' : undefined));
  return {
    id,
    label,
    family,
    model,
    async run(corpus: BenchmarkCorpus): Promise<ParseRunResult> {
      const provider = options.providerFor?.(corpus) ?? options.provider;
      const pipeline = new LogParserPipeline({
        llmProvider: provider,
        reflectionLlmProvider: options.reflectionProvider,
        drain: {
          ...drainConfigFor(corpus.name),
          absorbClosingBracket: options.absorbClosingBracket ?? true,
          ...(options.valueNamespaces === false
            ? { maskingInstructions: PRE_NAMESPACE_INSTRUCTIONS }
            : {}),
          ...(options.objcSelector === false
            ? {
                maskingInstructions: ENHANCED_MASKING_INSTRUCTIONS.filter(
                  (instruction) => instruction.maskName !== 'OBJC_BLOCK',
                ),
              }
            : {}),
          ...(options.alphaDate === false
            ? {
                maskingInstructions: ENHANCED_MASKING_INSTRUCTIONS.filter(
                  (instruction) => instruction.maskName !== 'ALPHA_DATE',
                ),
              }
            : {}),
          ...(options.qualifier === false
            ? {
                maskingInstructions: ENHANCED_MASKING_INSTRUCTIONS.filter(
                  (instruction) => instruction.maskName !== 'QUALIFIER',
                ),
              }
            : {}),
        },
        layers: {
          controlPlane: controlPlaneLayers(
            {
              ...switches,
              ...(options.narrowOnCompleteEvidence === undefined
                ? {}
                : { narrowOnCompleteEvidence: options.narrowOnCompleteEvidence }),
              ...(options.numberedNamesAreLiterals === undefined
                ? {}
                : { numberedNamesAreLiterals: options.numberedNamesAreLiterals }),
            },
            tuning,
            options.budget,
          ),
          dataPlane: {
            ...defaultPipelineConfig().dataPlane,
            eventSeparation: {
              ...defaultPipelineConfig().dataPlane.eventSeparation,
              ...options.eventSeparation,
            },
            // Spread the shipped defaults, then override only what the ablation names:
            // a benchmark that spells a default out inline is a benchmark that can drift
            // from the product without anyone noticing (docs/evaluation.md §"What would
            // make this a false claim").
            templateEnrichment: {
              ...defaultPipelineConfig().dataPlane.templateEnrichment,
              ...(options.bracketFrame === undefined ? {} : { bracketFrame: options.bracketFrame }),
            },
            spanCollapse: {
              enabled: options.spanCollapse ?? true,
              unboundedValueRun: options.valueRunUnbounded ?? true,
            },
            measuredUnits: { enabled: options.measuredUnits ?? true },
            siblingVocabulary: { enabled: options.siblingVocabulary ?? true },
            // Only the ablation names this switch: a benchmark that spells a default out
            // inline drifts from the product the moment the default moves.
            ...(options.widenLiterals === undefined
              ? {}
              : { literalVariance: { enabled: options.widenLiterals, quorum: 2 } }),
          },
        },
      });

      pipeline.parseBatch(corpus.lines);
      if (provider) await pipeline.flush();
      if (provider && pipeline.stats.providerErrors > 0) {
        // A failed provider call keeps the deterministic template in production, but a
        // benchmark row whose provider rejected every call would read as a free hybrid
        // that merely tied the engine. Fail the dataset instead of publishing it.
        throw new Error(
          `${id}/${corpus.name}: ${pipeline.stats.providerErrors} provider call(s) failed`,
        );
      }

      return {
        templates: rematch(pipeline, corpus),
        usage: usageOf(pipeline, options.reflectionProvider !== undefined),
      };
    },
  };
}

/** Every system id the CLI accepts, in display order. */
export const SYSTEM_IDS = [
  'drain-ts-default',
  'engine',
  'engine-no-collapse',
  'engine-no-value-run',
  'engine-no-closer-absorption',
  'engine-no-value-namespaces',
  'engine-no-objc-selector',
  'engine-no-qualifier',
  'engine-no-alpha-date',
  'engine-strict-minority',
  'engine-strict-outlier',
  'engine-no-units',
  'engine-no-siblings',
  'engine-no-witness',
  'engine-no-bracket-frame',
  'engine-no-word-vocabulary',
  'engine-no-digit-vocabulary',
  'engine-no-keyed-bracket-frame',
  'engine+literal-variance',
  'engine+llm',
  'engine+llm+strong-reflection',
  'engine+oracle',
  'engine+oracle-no-narrowing',
  'engine+llm-no-narrowing',
  'engine+oracle+narrowing',
  'engine+llm+narrowing',
  'engine+llm-no-numbered-names',
] as const;

/** An ablation definition: the switch turned off and how to name it. */
export interface AblationDefinition {
  readonly id: string;
  readonly label: string;
  readonly feature: AblatedFeature;
  readonly disabled: readonly string[];
}

/** Ablations of the hybrid engine, one mechanism at a time. */
export const ABLATIONS: readonly AblationDefinition[] = [
  {
    id: 'engine+llm-no-partitioning',
    label: 'Hybrid, no DBSCAN',
    feature: 'partitioning',
    disabled: ['dbscan partitioning'],
  },
  {
    id: 'engine+llm-random-sampling',
    label: 'Hybrid, random sampling',
    feature: 'sampling',
    disabled: ['entropy-DPP sampling'],
  },
  {
    id: 'engine+llm-no-reflection',
    label: 'Hybrid, no reflection',
    feature: 'self-reflection',
    disabled: ['self-reflection'],
  },
];

/**
 * A tuning sweep: one numeric knob moved, every mechanism left on.
 *
 * These runs exist to defend the defaults rather than to find a lucky setting.
 * A knob whose neighbourhood is flat is a knob nobody has to tune; a knob with a
 * cliff is a risk that belongs in the documentation, not only in the code.
 */
export interface SweepDefinition {
  readonly id: string;
  readonly label: string;
  readonly tuning: ControlTuning;
}

/** Tuning sweeps of the hybrid engine. */
export const SWEEPS: readonly SweepDefinition[] = [
  {
    id: 'engine+llm-eps03',
    label: 'Hybrid, DBSCAN epsilon 0.3',
    tuning: { ...DEFAULT_TUNING, dbscanEpsilon: 0.3 },
  },
  {
    id: 'engine+llm-eps07',
    label: 'Hybrid, DBSCAN epsilon 0.7',
    tuning: { ...DEFAULT_TUNING, dbscanEpsilon: 0.7 },
  },
  {
    id: 'engine+llm-samples3',
    label: 'Hybrid, 3 samples per group',
    tuning: { ...DEFAULT_TUNING, samplesPerBatch: 3 },
  },
  {
    id: 'engine+llm-pack16',
    label: 'Hybrid, 16 groups per call',
    tuning: { ...DEFAULT_TUNING, maxClustersPerCall: 16 },
  },
  {
    id: 'engine+llm-minpoints2',
    label: 'Hybrid, DBSCAN minPoints 2',
    tuning: { ...DEFAULT_TUNING, dbscanMinPoints: 2 },
  },
];

/** Build the system list requested by the CLI. */
export function buildSystems(
  requested: readonly string[],
  systemOptions: SystemOptions = {},
): BenchmarkSystem[] {
  // A dedicated reflector belongs to exactly one system. The CLI resolves it
  // once so both the control and the treatment see the same configured models;
  // spreading it into every system would silently turn `engine+llm` (the cheap
  // control) into a second strong-model run and invalidate the A/B comparison.
  // Strip it from the shared options and reattach it only where requested.
  const { reflectionProvider, ...options } = systemOptions;
  const systems: BenchmarkSystem[] = [];

  for (const id of requested) {
    switch (id) {
      case 'drain-ts-default':
        systems.push(drainTsDefaultSystem());
        break;
      case 'engine':
        systems.push(
          engineSystem('engine', 'log-parser (Drain only)', 'deterministic', FULL_SWITCHES),
        );
        break;
      case 'engine-no-collapse':
        // The 3.10 ablation: every switch the measured engine uses, minus span collapse.
        systems.push(
          engineSystem(
            'engine-no-collapse',
            'log-parser (no span collapse)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, spanCollapse: false },
          ),
        );
        break;
      case 'engine-no-closer-absorption':
        // The convention ablation: the engine minus the reading that a `>` with no opener
        // inside its token belongs to the value. Without it Hadoop keeps `vCores:<*>>`.
        systems.push(
          engineSystem(
            'engine-no-closer-absorption',
            'log-parser (closer kept literal)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, absorbClosingBracket: false },
          ),
        );
        break;
      case 'engine+literal-variance':
        // The one ablation that *adds* a mechanism: the engine read a position its own
        // members spell differently as a value. Without it a cluster keeps a literal its
        // members contradict and `match()` answers `null` for lines the pipeline parsed —
        // 33,947 of Spark's 16 million. It is priced rather than shipped because the
        // repair rewrites a cluster's template, and the rewrite resegments the corpus.
        systems.push(
          engineSystem(
            'engine+literal-variance',
            'log-parser (+ literal variance)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, widenLiterals: true },
          ),
        );
        break;
      case 'engine-no-value-namespaces':
        // The namespace ablation: the engine minus the whole reading that the name before
        // a call is a value. Mac keeps `com.apple.Addres(31211)`, Hadoop keeps
        // `jvm_1635735334421_0001_m_000000_0` split into four placeholders, and BGL keeps
        // `idotransportmgr.cpp` read as a host name.
        systems.push(
          engineSystem(
            'engine-no-value-namespaces',
            'log-parser (names kept literal)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, valueNamespaces: false },
          ),
        );
        break;
      case 'engine-no-alpha-date':
        // The date ablation: the engine minus the reading that `Sun Dec 04 04:49:06 2005`
        // is one value. Without it the weekday and the month stay literal and one event
        // is filed under eighty-four names.
        systems.push(
          engineSystem(
            'engine-no-alpha-date',
            'log-parser (date split)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, alphaDate: false },
          ),
        );
        break;
      case 'engine-no-qualifier':
        // The qualifier ablation: the engine minus the reading that the qualifier of a
        // `Qualifier::name` pair is a value. Without it Mac keeps `AirPort_Brcm43xx` and
        // `IO80211AWDLPeerManager` literal where the annotation masks them.
        systems.push(
          engineSystem(
            'engine-no-qualifier',
            'log-parser (qualifier literal)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, qualifier: false },
          ),
        );
        break;
      case 'engine-no-objc-selector':
        // The selector ablation: the engine minus the reading that `__73-[…]` is one
        // value. Without it Mac keeps `__<*>-…`, a template no oracle contains.
        systems.push(
          engineSystem(
            'engine-no-objc-selector',
            'log-parser (selector index split)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, objcSelector: false },
          ),
        );
        break;
      case 'engine-no-value-run':
        // The value-list ablation: a run may collapse only within the width ceiling, so
        // HDFS's ninety-nine-block delete goes back to one template per width.
        systems.push(
          engineSystem(
            'engine-no-value-run',
            'log-parser (no value-list run)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, valueRunUnbounded: false },
          ),
        );
        break;
      case 'engine-no-siblings':
        // The sibling-vocabulary ablation: every switch the measured engine uses, minus
        // the merge that reads a family of one-off spellings as one event.
        systems.push(
          engineSystem(
            'engine-no-siblings',
            'log-parser (no sibling merge)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, siblingVocabulary: false },
          ),
        );
        break;
      case 'engine-no-witness':
        // The witness-literal ablation: a literal the majority spells is not kept when a
        // value spellings appears beside it, so `tty=NODEVssh` goes back to `<*>`.
        systems.push(
          engineSystem(
            'engine-no-witness',
            'log-parser (no witnessed literal)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, witnessLiteral: false },
            },
          ),
        );
        break;
      case 'engine-no-word-vocabulary':
        // The word-vocabulary ablation: a second closed position stays ambiguous, so
        // `Task … to SCHEDULED` goes back to `Task … to <*>`.
        systems.push(
          engineSystem(
            'engine-no-word-vocabulary',
            'log-parser (no word vocabulary)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, wordVocabulary: false },
            },
          ),
        );
        break;
      case 'engine-no-digit-vocabulary':
        // The digit-name ablation: a closed vocabulary of interface/device names
        // below the minority floor is refused, so HPC's rare interface keeps `<*>`.
        systems.push(
          engineSystem(
            'engine-no-digit-vocabulary',
            'log-parser (no digit-name vocabulary)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, digitVocabulary: false },
            },
          ),
        );
        break;
      case 'engine-no-keyed-bracket-frame':
        // The keyed bracket-frame ablation: a keyed vocabulary of typed frames is refused
        // as a value again, so Mac's `platformWoWEnable: WWEN[...]` keeps `<*>`.
        systems.push(
          engineSystem(
            'engine-no-keyed-bracket-frame',
            'log-parser (no keyed bracket frame)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, keyedBracketFrame: false },
            },
          ),
        );
        break;
      case 'engine-no-bracket-frame':
        // The bracket-frame ablation: a `[`…`]` pair is only recovered when a marker
        // isolated the value inside it, so `[LNKA]` goes back to `<*>`.
        systems.push(
          engineSystem(
            'engine-no-bracket-frame',
            'log-parser (no bracket frame)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, bracketFrame: false },
          ),
        );
        break;
      case 'engine-no-units':
        // The 3.12 ablation: a quantity keeps its unit as literal text, so `5.2 KB` stays
        // two tokens and the annotation's one wildcard cannot be reached.
        systems.push(
          engineSystem(
            'engine-no-units',
            'log-parser (unit kept literal)',
            'deterministic',
            FULL_SWITCHES,
            { ...options, measuredUnits: false },
          ),
        );
        break;
      case 'engine-strict-minority':
        // The historical floor: a minority spelling was never structural, so a second
        // spelling had to appear three times to be a vocabulary at all.
        systems.push(
          engineSystem(
            'engine-strict-minority',
            'log-parser (floor only, no sibling literal)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, structuralLiteral: false },
            },
          ),
        );
        break;
      case 'engine-strict-outlier':
        // The historical outlier test: a placeholder inside the spelling refused the pair,
        // even when the two spellings were different text.
        systems.push(
          engineSystem(
            'engine-strict-outlier',
            'log-parser (outlier by value)',
            'deterministic',
            FULL_SWITCHES,
            {
              ...options,
              eventSeparation: { ...options.eventSeparation, alternativeText: false },
            },
          ),
        );
        break;
      case 'engine+oracle':
        // The ceiling of any model-driven path through the shipped control plane:
        // the same pipeline, answered by the corpus's own annotation. See
        // `benchmark/oracle.ts` for what the number can and cannot mean.
        systems.push(
          engineSystem('engine+oracle', 'log-parser (hybrid, oracle)', 'hybrid', FULL_SWITCHES, {
            ...options,
            providerFor: (corpus) => new OracleProvider(corpus),
          }),
        );
        break;
      case 'engine+llm':
        if (!options.provider)
          throw new Error('engine+llm requires DEEPSEEK_API_KEY or LOG_PARSER_BENCH_LLM_API_KEY');
        systems.push(
          engineSystem('engine+llm', 'log-parser (hybrid)', 'hybrid', FULL_SWITCHES, options),
        );
        break;
      case 'engine+llm+strong-reflection':
        // LibreLog (ACM TOSEM 2026) RQ6: extract with the cheap model, spend the
        // strong model only on groups that fail verification. Requires a dedicated
        // reflection provider; without one the run fails instead of silently
        // degrading to `engine+llm` and publishing a number the strong model never
        // produced. The reflector is attached here only — never to the control.
        if (!options.provider || !reflectionProvider)
          throw new Error(
            'engine+llm+strong-reflection requires a primary provider and LOG_PARSER_BENCH_REFLECTION_MODEL',
          );
        systems.push(
          engineSystem(
            'engine+llm+strong-reflection',
            'log-parser (hybrid, strong reflection)',
            'hybrid',
            FULL_SWITCHES,
            { ...options, reflectionProvider },
          ),
        );
        break;
      case 'engine+oracle-no-narrowing':
        // The narrowing ablation: a perfect answer may only widen, so a masked value
        // the annotation restores as text keeps its placeholder.
        systems.push(
          engineSystem(
            'engine+oracle-no-narrowing',
            'log-parser (hybrid, oracle, no narrowing)',
            'hybrid',
            FULL_SWITCHES,
            {
              ...options,
              narrowOnCompleteEvidence: false,
              providerFor: (corpus) => new OracleProvider(corpus),
            },
          ),
        );
        break;
      case 'engine+llm-no-narrowing':
        if (!options.provider)
          throw new Error(
            'engine+llm-no-narrowing requires DEEPSEEK_API_KEY or LOG_PARSER_BENCH_LLM_API_KEY',
          );
        systems.push(
          engineSystem(
            'engine+llm-no-narrowing',
            'log-parser (hybrid, no narrowing)',
            'hybrid',
            FULL_SWITCHES,
            { ...options, narrowOnCompleteEvidence: false },
          ),
        );
        break;
      case 'engine+oracle+narrowing':
        // The opt-in narrowing ceiling: complete evidence may restore a literal the
        // annotation keeps. It gains +1.51pp on the oracle (the answer is ground truth)
        // but costs the real model 2.15pp, so it is a measured experiment, not a default.
        systems.push(
          engineSystem(
            'engine+oracle+narrowing',
            'log-parser (hybrid, oracle, narrowing)',
            'hybrid',
            FULL_SWITCHES,
            {
              ...options,
              narrowOnCompleteEvidence: true,
              providerFor: (corpus) => new OracleProvider(corpus),
            },
          ),
        );
        break;
      case 'engine+llm+narrowing':
        if (!options.provider)
          throw new Error(
            'engine+llm+narrowing requires DEEPSEEK_API_KEY or LOG_PARSER_BENCH_LLM_API_KEY',
          );
        systems.push(
          engineSystem(
            'engine+llm+narrowing',
            'log-parser (hybrid, narrowing)',
            'hybrid',
            FULL_SWITCHES,
            { ...options, narrowOnCompleteEvidence: true },
          ),
        );
        break;
      case 'engine+llm-no-numbered-names':
        if (!options.provider)
          throw new Error(
            'engine+llm-no-numbered-names requires DEEPSEEK_API_KEY or LOG_PARSER_BENCH_LLM_API_KEY',
          );
        systems.push(
          engineSystem(
            'engine+llm-no-numbered-names',
            'log-parser (hybrid, numbered names as values)',
            'hybrid',
            FULL_SWITCHES,
            { ...options, numberedNamesAreLiterals: false },
          ),
        );
        break;
      default: {
        const sweep = SWEEPS.find((candidate) => candidate.id === id);
        if (sweep) {
          if (!options.provider) throw new Error(`${id} requires an LLM provider`);
          systems.push(
            engineSystem(sweep.id, sweep.label, 'hybrid', FULL_SWITCHES, options, sweep.tuning),
          );
          break;
        }

        const ablation = ABLATIONS.find((candidate) => candidate.id === id);
        if (!ablation)
          throw new Error(
            `unknown system: ${id}. Known: ${SYSTEM_IDS.join(', ')}, ` +
              `${ABLATIONS.map((a) => a.id).join(', ')}, ${SWEEPS.map((s) => s.id).join(', ')}`,
          );
        if (!options.provider) throw new Error(`${id} requires an LLM provider`);
        systems.push(
          engineSystem(ablation.id, ablation.label, 'hybrid', ablate(ablation.feature), options),
        );
      }
    }
  }

  return systems;
}
