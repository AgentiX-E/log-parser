export { Evaluator } from './Evaluator.js';
export type { ParsedLogEntry, GroundTruthEntry, ParsingEvaluationResult } from './Evaluator.js';
export {
  computeTemplateMetrics,
  macroAverage,
  TemplateMetricsInputError,
} from './templateMetrics.js';
export type { TemplateMetrics } from './templateMetrics.js';
export { BenchmarkRunner } from './BenchmarkRunner.js';
export type { BenchmarkDataset } from './BenchmarkRunner.js';
export { DatasetLoader, DATASET_NAMES } from './DatasetLoader.js';
export type { DatasetName } from './DatasetLoader.js';
export {
  boundOfLine,
  buildCeilingReport,
  computeTokenCeiling,
  renderCeilingMarkdown,
  tokensOf,
} from './tokenCeiling.js';
export type { CeilingReport, CeilingReportEntry, LineBound, TokenCeiling } from './tokenCeiling.js';
export {
  computeStratifiedMetrics,
  isRareGroup,
  partitionByRarity,
  RARE_GROUP_THRESHOLD,
} from './rarityStratification.js';
export type { RarityPartition, StratifiedMetrics } from './rarityStratification.js';
export { augmentRareGroup, deriveValueVariants, semanticCategoryOf } from './RareGroupAugmenter.js';
export type { AugmentOptions, SemanticCategory } from './RareGroupAugmenter.js';
