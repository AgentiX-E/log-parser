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
} from './types';
export { BaselineAnomalyDetector, type AnomalyDetectorOptions } from './AnomalyDetector';
export {
  LogAggregationEngine,
  type AggregationInput,
  type LineClassification,
  type LogAggregationEngineOptions,
  type LogAggregationStats,
} from './LogAggregationEngine';
export { OVERFLOW_BUCKET_SIGNATURE, mergeSnapshots, rollupSnapshots } from './mergeSnapshots';
export { deriveTemplate } from './signature';
export { TimeWindowAggregator, buildSignature } from './TimeWindowAggregator';
