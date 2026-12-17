// ── LLM interfaces ──
export type {
  ILLMProvider,
  IBatchLLMProvider,
  BatchExtractionOptions,
  LlmTemplateResult,
  LlmBatchExtractionResult,
  VariableAnnotation,
  VariableCategory,
} from './llm/ILLMProvider.js';
export { supportsBatching } from './llm/ILLMProvider.js';

// ── Semantic position adjudication (optional provider capability) ──
export type {
  IPositionAdjudicator,
  PositionAdjudicationRequest,
  PositionAdjudicationResult,
  PositionAdjudicationUsage,
  PositionAdjudicationResponse,
  ICorpusConventionAuditor,
  CorpusConventionAuditResponse,
} from './llm/PositionAdjudicator.js';
export {
  POSITION_ADJUDICATION_SYSTEM_PROMPT,
  CONVENTION_AUDIT_SYSTEM_PROMPT,
  MAX_CONVENTION_SUSPECTS,
  buildConventionAuditPrompt,
  buildPositionAdjudicationPrompt,
  isCorpusConventionAuditor,
  isPositionAdjudicator,
  normalizeSuspectIndices,
  normalizeVariablePositions,
} from './llm/PositionAdjudicator.js';

// ── Embedding interfaces ──
export type { IEmbeddingProvider } from './embedding/IEmbeddingProvider.js';

// ── Persistence interface ──
export type { IPersistenceProvider } from './persistence/IPersistenceProvider.js';

// ── Pipeline types ──
export type {
  DrainResult,
  DrainMatch,
  ExtractedParam,
  LogTemplate,
  LogParseResult,
  ParseSource,
  PipelineLayerConfig,
  PipelineStats,
  PipelineBudget,
  PartitioningMethod,
  SamplingMethod,
  LooseMatchPolicy,
} from './pipeline/types.js';
export { defaultPipelineConfig } from './pipeline/types.js';

// ── Pipeline ──
export { LogParserPipeline, type LogParserPipelineConfig } from './pipeline/LogParserPipeline.js';

// ── Data plane ──
export {
  DrainDataPlane,
  type DrainDataPlaneConfig,
  type DrainEngineType,
} from './data/DrainDataPlane.js';

// ── Masking ──
export {
  ENHANCED_MASKING_INSTRUCTIONS,
  PRE_NAMESPACE_INSTRUCTIONS,
  HOSTNAME_MASK,
  HYPHEN_HOST_MASK,
  BRACKET_ID_MASK,
  BARE_HEX_MASK,
  UUID_NODASH_MASK,
  IP_MASK,
  HOST_PORT_MASK,
  HTTP_TARGET_MASK,
  BLOCK_ID_MASK,
  SYSLOG_NUM_MASK,
  UUID_MASK,
  EMAIL_MASK,
  PATH_MASK,
  HEX_MASK,
  DECIMAL_MASK,
  NUM_MASK,
  /** The URI span rule, exported with the decision it makes about framing punctuation. */
  URI_MASK,
  /**
   * Split a candidate span into the value and the closers it did not open.
   *
   * A rule that claims a whole token (a URI, a path, an address) has to leave the line's own
   * brackets behind: a template that omits a character its members carry admits lines it has
   * never seen. Exported because a caller writing such a rule faces the same decision.
   */
  splitFramingClosers,
} from './masking/EnhancedMasking.js';
/**
 * The element a custom masking chain is written from.
 *
 * Re-exported because a caller who needs a chain for their own syntax must not have to add
 * `@agentix-e/drain-ts` to their manifest to name its type: the package that reads the chain
 * is the package that owns the contract. See `docs/generic-text.md`.
 */
export { MaskingInstruction } from '@agentix-e/drain-ts';
export type { AbstractMaskingInstruction } from '@agentix-e/drain-ts';

// ── Classifier ──
export {
  VariableTypeClassifier,
  type ClassificationResult,
  type VariableType,
} from './classifier/VariableTypeClassifier.js';

// ── Preprocessing ──
export { MultiLangTokenizer } from './preprocessing/MultiLangTokenizer.js';
export {
  detectLanguage as LanguageDetector,
  type SupportedLanguage,
} from './preprocessing/LanguageDetector.js';
export { StructuredLogExtractor } from './preprocessing/StructuredLogExtractor.js';

// ── Tokenizers ──
export type { ITokenizer } from './preprocessing/tokenizers/ITokenizer.js';
export { EnglishTokenizer } from './preprocessing/tokenizers/EnglishTokenizer.js';
export { ChineseTokenizer } from './preprocessing/tokenizers/ChineseTokenizer.js';
export { JapaneseTokenizer } from './preprocessing/tokenizers/JapaneseTokenizer.js';
export { FallbackTokenizer } from './preprocessing/tokenizers/FallbackTokenizer.js';

// ── Adapters ──
export type { LogInputAdapter } from './preprocessing/adapters/LogInputAdapter.js';
export { SyslogAdapter } from './preprocessing/adapters/SyslogAdapter.js';
export { ApacheAdapter } from './preprocessing/adapters/ApacheAdapter.js';
export { JsonLogAdapter } from './preprocessing/adapters/JsonLogAdapter.js';
export { AutoDetectAdapter } from './preprocessing/adapters/AutoDetectAdapter.js';

// ── Embedding ──
export { TfIdfVectorizer } from './embedding/TfIdfVectorizer.js';
export { cosineSimilarity, cosineDistance, jaccardSimilarity } from './embedding/Similarity.js';

// ── Cache ──
export { AdaptiveTemplateCache } from './cache/AdaptiveTemplateCache.js';
export { RagTemplateRetriever } from './cache/RagTemplateRetriever.js';

// ── Control plane ──
export { PartitioningEngine } from './control/PartitioningEngine.js';
export type { MissEvent } from './control/PartitioningEngine.js';
export {
  isAtLeastAsGeneralToken,
  isWidening,
  selectAdoptionTargets,
} from './control/ClusterAdoption.js';
export type { ClusterEvidence } from './control/ClusterAdoption.js';
export { DppSampler } from './control/DppSampler.js';
export { MissAccumulator } from './control/MissAccumulator.js';
export { SelfReflectionLoop } from './control/SelfReflectionLoop.js';

// ── Adaptive Learning ──
export { AdaptiveLearner } from './learning/AdaptiveLearner.js';
export { PromptBuilder } from './control/PromptBuilder.js';
export { ModelRouter } from './control/ModelRouter.js';
export { PostProcessor } from './control/PostProcessor.js';
export type { PostProcessorOptions } from './control/PostProcessor.js';
export {
  BatchLLMParser,
  attributeUsage,
  packGroups,
  estimateTokens,
} from './control/BatchLLMParser.js';
export type {
  BatchLLMParserConfig,
  GroupParseOutcome,
  SampleGroup,
} from './control/BatchLLMParser.js';
export { EntropyDppSampler, informationScores } from './control/EntropyDppSampler.js';
export type { SampledIndex, SamplingStrategy } from './control/EntropyDppSampler.js';
export { BudgetGuard, DEFAULT_MODEL_PRICING, TokenLedger } from './control/TokenLedger.js';
export type {
  BudgetDecision,
  LlmCallInput,
  LlmCallRecord,
  LlmCallTier,
  ModelPricing,
  TokenBudget,
  TokenLedgerTotals,
} from './control/TokenLedger.js';

// ── Template memory & matching ──
export { TemplateRegistry } from './cache/TemplateRegistry.js';
export type {
  RefineDecision,
  RegisteredTemplate,
  TemplateRegistryOptions,
} from './cache/TemplateRegistry.js';
export { TemplateRegex, escapeRegExp } from './templating/TemplateRegex.js';
export type {
  MatchTier,
  PlaceholderCategory,
  TemplateRegexOptions,
} from './templating/TemplateRegex.js';
export {
  isPlaceholder,
  isWildcard,
  normalizeTemplateWhitespace,
  templateIdentity,
  toAbstractTemplate,
  tokenizeTemplate,
} from './templating/TemplateCanonicalizer.js';
export type { AbstractTemplateOptions } from './templating/TemplateCanonicalizer.js';
export { enrichTemplateTokens, enrichWildcard } from './templating/TemplateFrame.js';
export { hasRunToken } from './templating/RunTemplate.js';
export {
  DEFAULT_PLACEHOLDER_LEXICON,
  DEFAULT_PLACEHOLDER_TYPES,
  PlaceholderLexicon,
} from './templating/PlaceholderLexicon.js';
export type { PlaceholderType } from './templating/PlaceholderLexicon.js';
export {
  countPlaceholders,
  countPlaceholderTokens,
  hasPlaceholder,
  templateTokens,
} from './templating/placeholders.js';

// ── Granularity ──
export { GranularityDistance, GranularityCalibrator } from './granularity/index.js';
export type { GranularityPreference, GranularityConfig } from './granularity/index.js';

// ── Evaluation ──
export {
  Evaluator,
  BenchmarkRunner,
  DatasetLoader,
  DATASET_NAMES,
  computeTemplateMetrics,
  macroAverage,
  TemplateMetricsInputError,
  boundOfLine,
  buildCeilingReport,
  computeTokenCeiling,
  renderCeilingMarkdown,
  tokensOf,
  computeStratifiedMetrics,
  isRareGroup,
  partitionByRarity,
  RARE_GROUP_THRESHOLD,
  augmentRareGroup,
  deriveValueVariants,
  semanticCategoryOf,
} from './evaluation/index.js';
export type {
  ParsedLogEntry,
  GroundTruthEntry,
  ParsingEvaluationResult,
  BenchmarkDataset,
  DatasetName,
  TemplateMetrics,
  CeilingReport,
  CeilingReportEntry,
  LineBound,
  TokenCeiling,
  RarityPartition,
  StratifiedMetrics,
  AugmentOptions,
  SemanticCategory,
} from './evaluation/index.js';

// ── Optimization ──
export { ConfigAutoTuner, ConfigExporter, WeeklyReplay } from './optimization/index.js';
export type {
  TunerConfig,
  TunerResult,
  TunerParamSpace,
  TunerEvalStep,
  WeeklyReplayResult,
} from './optimization/index.js';

// ── Benchmark harness ──
export {
  controlPlaneLayers,
  DEFAULT_TUNING,
  FULL_SWITCHES,
  type ControlSwitches,
  type ControlTuning,
} from './benchmark/tuning.js';

export {
  DEFAULT_PROMPT_SHARE,
  ZERO_COST,
  estimateCost,
  resolvePricing,
  formatDelta,
  formatPercent,
  formatTokens,
  formatUsd,
  gapToSota,
  rankSystems,
  datasetCoverage,
  renderDatasetMatrixMarkdown,
  renderLeaderboardMarkdown,
  ablationVariantFrom,
  computeAblationDeltas,
  renderAblationMarkdown,
  sortByImpact,
  BenchmarkAlignmentError,
  runSuite,
  renderAccuracyCostChart,
  tokenToX,
  DIVERGENCE_KINDS,
  classifyDivergence,
  diagnoseCorpus,
  dominantKind,
  emptyKindCounts,
  renderDiagnosisMarkdown,
  sumKinds,
  tokenizeForDiff,
} from './benchmark/index.js';
export type {
  CostBreakdown,
  CostInput,
  LeaderboardOptions,
  SotaGap,
  SotaReference,
  AblationDelta,
  AblationOptions,
  AblationVariant,
  SuiteOptions,
  SuiteProgress,
  SuiteResult,
  BenchmarkCorpus,
  BenchmarkSystem,
  DatasetFailure,
  DatasetResult,
  ParseRunResult,
  RunUsage,
  SystemFamily,
  SystemResult,
  ChartMetric,
  CostChartOptions,
  CostPoint,
  ProductKind,
  CorpusDiagnosis,
  DiagnosisReport,
  DivergenceKind,
  ExplainedPair,
} from './benchmark/index.js';

// ── Classification ──
export {
  SEVERITY_NUMBER,
  SeverityClassifier,
  BUILTIN_CATEGORY_RULES,
  CategoryClassifier,
} from './classification/index.js';
export type {
  LogSeverity,
  SeverityOptions,
  SeverityResult,
  BuiltinCategory,
  LogCategory,
  CategoryRule,
  CategoryClassifierOptions,
  CategoryQueryOptions,
  CategoryVerdict,
} from './classification/index.js';

// ── Aggregation ──
export {
  DETECTOR_STATE_VERSION,
  OVERFLOW_BUCKET_SIGNATURE,
  TimeWindowAggregator,
  BaselineAnomalyDetector,
  LogAggregationEngine,
  NoveltyDetector,
  buildSignature,
  composeAnomalyHooks,
  deriveTemplate,
  mergeSnapshots,
  rollupSnapshots,
} from './aggregation/index.js';
export type {
  AggregatedBucket,
  AggregationConfig,
  AggregationEvent,
  AggregationInput,
  AggregationSignal,
  AggregationSnapshot,
  AggregationStats,
  AnomalyDetectorOptions,
  AnomalyHook,
  BaselineState,
  BaselineStateRow,
  DetectorName,
  DeviationSignal,
  LineClassification,
  LogAggregationEngineOptions,
  LogAggregationStats,
  NoveltyDetectorOptions,
  NoveltyScope,
  NoveltySignal,
  NoveltyState,
  NoveltyStateRow,
  NoveltyStats,
} from './aggregation/index.js';
