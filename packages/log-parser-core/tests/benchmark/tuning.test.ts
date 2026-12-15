/**
 * Control-plane configuration used by the benchmark.
 *
 * This object is the only difference between systems that share a name, so it is
 * tested directly instead of being observed through a corpus run: a sweep that
 * silently failed to change `epsilon` would look like "the knob does not matter",
 * which is the most expensive possible false conclusion.
 */
import { describe, it, expect } from 'vitest';
import {
  controlPlaneLayers,
  DEFAULT_TUNING,
  FULL_SWITCHES,
  type ControlSwitches,
} from '../../src/benchmark/tuning.js';

describe('controlPlaneLayers', () => {
  it('builds the measured defaults', () => {
    const layers = controlPlaneLayers();

    expect(layers.enabled).toBe(true);
    expect(layers.partitioning).toEqual({
      method: 'dbscan',
      dbscan: { epsilon: 0.5, minPoints: 3 },
      keepNoiseAsSingletons: true,
    });
    expect(layers.sampling).toEqual({ method: 'entropy-dpp', samplesPerBatch: 5 });
    expect(layers.batch).toEqual({
      maxSize: 50,
      maxWaitMs: 5000,
      maxClustersPerCall: 8,
      maxEstimatedTokensPerCall: 6000,
    });
    expect(layers.looseMatchPolicy).toBe('adopt');
  });

  it('carries complete-evidence narrowing through a switch, off by default', () => {
    expect(controlPlaneLayers().narrowOnCompleteEvidence).toBe(false);
    expect(
      controlPlaneLayers({ ...FULL_SWITCHES, narrowOnCompleteEvidence: true })
        .narrowOnCompleteEvidence,
    ).toBe(true);
    expect(
      controlPlaneLayers({ ...FULL_SWITCHES, narrowOnCompleteEvidence: undefined })
        .narrowOnCompleteEvidence,
    ).toBe(false);
  });

  it('carries the numbered-name literal switch through a switch', () => {
    expect(controlPlaneLayers(FULL_SWITCHES).numberedNamesAreLiterals).toBe(true);
    expect(
      controlPlaneLayers({ ...FULL_SWITCHES, numberedNamesAreLiterals: false })
        .numberedNamesAreLiterals,
    ).toBe(false);
    expect(
      controlPlaneLayers({ ...FULL_SWITCHES, numberedNamesAreLiterals: undefined })
        .numberedNamesAreLiterals,
    ).toBe(true);
  });

  it('carries reflection iterations through a switch', () => {
    const off = controlPlaneLayers({ ...FULL_SWITCHES, selfReflection: false });
    expect(off.selfReflection).toEqual({ enabled: false, maxIterations: 3 });
  });

  it('disables DBSCAN when the ablation says so', () => {
    const single: ControlSwitches = { ...FULL_SWITCHES, partitioningMethod: 'single' };
    expect(controlPlaneLayers(single).partitioning.method).toBe('single');
  });

  it('applies each tuning knob to its own field', () => {
    const layers = controlPlaneLayers(FULL_SWITCHES, {
      ...DEFAULT_TUNING,
      dbscanEpsilon: 0.3,
      dbscanMinPoints: 5,
      samplesPerBatch: 3,
      maxClustersPerCall: 16,
    });

    expect(layers.partitioning.dbscan).toEqual({ epsilon: 0.3, minPoints: 5 });
    expect(layers.sampling.samplesPerBatch).toBe(3);
    expect(layers.batch.maxClustersPerCall).toBe(16);
  });

  it('omits the budget key unless a ceiling is given', () => {
    expect('budget' in controlPlaneLayers()).toBe(false);

    const capped = controlPlaneLayers(FULL_SWITCHES, DEFAULT_TUNING, {
      maxTotalTokens: 1000,
      maxCalls: 3,
    });
    expect(capped.budget).toEqual({ maxTotalTokens: 1000, maxCalls: 3 });
  });
});
