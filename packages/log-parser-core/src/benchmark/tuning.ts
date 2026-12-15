/**
 * Control-plane configuration under test.
 *
 * The benchmark has two independent axes and they answer different questions:
 *
 * - a **switch** says *whether* a mechanism runs (`dbscan` vs `single`, reflection
 *   on or off) and is what an ablation moves;
 * - a **knob** says how finely it runs (`epsilon`, samples per group, groups per
 *   call) and is what a sweep moves.
 *
 * Both belong here rather than in the runner for one reason: the layer object is
 * the only thing that distinguishes two systems that share a name, so it has to be
 * constructible and assertable without running a corpus.
 */

import type { PipelineBudget, PipelineLayerConfig } from '../pipeline/types.js';

/** Which mechanisms run. */
export interface ControlSwitches {
  readonly partitioningMethod: 'dbscan' | 'single';
  readonly samplingMethod: 'entropy-dpp' | 'random';
  readonly selfReflection: boolean;
  /** Allow narrowing on complete evidence. Off by default: it regressed the real model. */
  readonly narrowOnCompleteEvidence?: boolean;
  /** Read numbered names (`eth1`, `sda1`) as literals rather than values. */
  readonly numberedNamesAreLiterals?: boolean;
}

/** How finely each mechanism runs. */
export interface ControlTuning {
  readonly dbscanEpsilon: number;
  readonly dbscanMinPoints: number;
  readonly samplesPerBatch: number;
  readonly maxClustersPerCall: number;
}

/** The values every published run used. */
export const DEFAULT_TUNING: ControlTuning = {
  dbscanEpsilon: 0.5,
  dbscanMinPoints: 3,
  samplesPerBatch: 5,
  maxClustersPerCall: 8,
};

/** Every mechanism on. */
export const FULL_SWITCHES: ControlSwitches = {
  partitioningMethod: 'dbscan',
  samplingMethod: 'entropy-dpp',
  selfReflection: true,
  narrowOnCompleteEvidence: false,
  numberedNamesAreLiterals: true,
};

/**
 * Layer configuration for one control-plane configuration.
 *
 * `enabled` is unconditional: the caller only builds a hybrid system when a
 * provider exists, and the factory refuses the id without one. Expressing the
 * condition twice is how the two copies eventually disagree.
 */
export function controlPlaneLayers(
  switches: ControlSwitches = FULL_SWITCHES,
  tuning: ControlTuning = DEFAULT_TUNING,
  budget?: PipelineBudget,
): PipelineLayerConfig['controlPlane'] {
  return {
    enabled: true,
    partitioning: {
      method: switches.partitioningMethod,
      dbscan: { epsilon: tuning.dbscanEpsilon, minPoints: tuning.dbscanMinPoints },
      keepNoiseAsSingletons: true,
    },
    sampling: { method: switches.samplingMethod, samplesPerBatch: tuning.samplesPerBatch },
    // Adopting a learned template for a loose structural match is cheaper than an
    // LLM call and keeps the event identity, so every measured system uses it.
    looseMatchPolicy: 'adopt',
    selfReflection: { enabled: switches.selfReflection, maxIterations: 3 },
    narrowOnCompleteEvidence: switches.narrowOnCompleteEvidence ?? false,
    numberedNamesAreLiterals: switches.numberedNamesAreLiterals ?? true,
    batch: {
      maxSize: 50,
      maxWaitMs: 5000,
      maxClustersPerCall: tuning.maxClustersPerCall,
      maxEstimatedTokensPerCall: 6000,
    },
    ...(budget === undefined ? {} : { budget }),
  };
}
