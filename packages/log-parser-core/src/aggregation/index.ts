/**
 * Log aggregation: windowed counting of event types, with classification,
 * cross-source merging and anomaly hooks.
 */

export type {
  AggregatedBucket,
  AggregationConfig,
  AggregationEvent,
  AggregationSignal,
  AggregationSnapshot,
  AggregationStats,
  AnomalyHook,
  DeviationSignal,
  NoveltySignal,
} from './types';
export { BaselineAnomalyDetector, type AnomalyDetectorOptions } from './AnomalyDetector';
export { composeAnomalyHooks } from './composeAnomalyHooks';
export {
  DETECTOR_STATE_VERSION,
  type BaselineState,
  type BaselineStateRow,
  type DetectorName,
  type NoveltyState,
  type NoveltyStateRow,
} from './detectorState';
export {
  LogAggregationEngine,
  type AggregationInput,
  type LineClassification,
  type LogAggregationEngineOptions,
  type LogAggregationStats,
} from './LogAggregationEngine';
export { OVERFLOW_BUCKET_SIGNATURE, mergeSnapshots, rollupSnapshots } from './mergeSnapshots';
export {
  NoveltyDetector,
  type NoveltyDetectorOptions,
  type NoveltyScope,
  type NoveltyStats,
} from './NoveltyDetector';
export { deriveTemplate } from './signature';
export { TimeWindowAggregator, buildSignature } from './TimeWindowAggregator';
