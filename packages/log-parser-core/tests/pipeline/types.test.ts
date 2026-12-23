import { describe, it, expect } from 'vitest';
import { defaultPipelineConfig } from '../../src/pipeline/types.js';

describe('defaultPipelineConfig', () => {
  it('returns dataPlane enabled by default', () => {
    const config = defaultPipelineConfig();
    expect(config.dataPlane.enabled).toBe(true);
  });

  it('enables the control plane by default but makes it inert without a provider', () => {
    const config = defaultPipelineConfig();
    expect(config.controlPlane.enabled).toBe(true);
  });

  it('has sensible drain defaults', () => {
    const config = defaultPipelineConfig();
    expect(config.dataPlane.drain?.simTh).toBe(0.7);
    expect(config.dataPlane.drain?.depth).toBe(4);
    expect(config.dataPlane.drain?.maxChildren).toBe(100);
    expect(config.dataPlane.drain?.maxClusters).toBeNull();
  });

  it('has sensible batch defaults', () => {
    const config = defaultPipelineConfig();
    expect(config.controlPlane.batch.maxSize).toBe(50);
    expect(config.controlPlane.batch.maxWaitMs).toBe(5000);
  });

  it('has sensible partitioning defaults', () => {
    const config = defaultPipelineConfig();
    expect(config.controlPlane.partitioning.method).toBe('dbscan');
    expect(config.controlPlane.partitioning.dbscan?.epsilon).toBe(0.5);
    expect(config.controlPlane.partitioning.dbscan?.minPoints).toBe(3);
  });

  it('has sensible sampling defaults', () => {
    const config = defaultPipelineConfig();
    expect(config.controlPlane.sampling.method).toBe('entropy-dpp');
    expect(config.controlPlane.sampling.samplesPerBatch).toBe(5);
  });

  it('has enabled self-reflection with 3 max iterations', () => {
    const config = defaultPipelineConfig();
    expect(config.controlPlane.selfReflection.enabled).toBe(true);
    expect(config.controlPlane.selfReflection.maxIterations).toBe(3);
  });

  it('has tokenization defaults', () => {
    const config = defaultPipelineConfig();
    // Off by default: it is opt-in work, and it was documented as on while no code
    // read it — the one combination that is worse than either state.
    expect(config.tokenization.languageDetection).toBe(false);
    expect(config.tokenization.fallbackLanguage).toBe('en');
  });

  it('pins the shipped data-plane switches the benchmark ablates', () => {
    // Each of these is a switch the SOTA harness turns *off* to price one mechanism, so an
    // accidental change here silently renames the baseline the ablation is measured
    // against. The harness reads this object for its non-ablated fields for the same
    // reason: a benchmark that spells a default out inline can drift from the product.
    const config = defaultPipelineConfig();
    expect(config.dataPlane.spanCollapse).toEqual({ enabled: true, unboundedValueRun: true });
    expect(config.dataPlane.measuredUnits.enabled).toBe(true);
    expect(config.dataPlane.siblingVocabulary.enabled).toBe(true);
    expect(config.dataPlane.templateEnrichment.bracketFrame).toBe(true);
    expect(config.dataPlane.eventSeparation.witnessLiteral).toBe(true);
    expect(config.dataPlane.eventSeparation.wordVocabulary).toBe(true);
    expect(config.dataPlane.eventSeparation.pairedLiteral).toBe(true);
  });

  it('returns a frozen-like config structure', () => {
    const config1 = defaultPipelineConfig();
    const config2 = defaultPipelineConfig();
    expect(config1).toEqual(config2);
    // Ensure no shared mutable references
    (config1.dataPlane.drain as { simTh: number }).simTh = 0.99;
    expect(config2.dataPlane.drain!.simTh).toBe(0.7);
  });
});
