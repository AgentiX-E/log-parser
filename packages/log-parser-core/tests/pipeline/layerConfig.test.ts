import { describe, expect, it } from 'vitest';

import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline';
import {
  type DeepPartial,
  type PipelineLayerConfig,
  defaultPipelineConfig,
} from '../../src/pipeline/types';

/**
 * The layer config is two levels tall and a caller usually wants to change one
 * switch. `Partial<PipelineLayerConfig>` promised that and delivered one level:
 * `{ dataPlane: { enabled: false } }` was rejected by the compiler for missing
 * `templateEnrichment`, even though the pipeline has always merged it deeply.
 *
 * These tests read the config the pipeline actually resolved, so they assert
 * what runs rather than what was passed.
 */
function layersOf(layers: DeepPartial<PipelineLayerConfig>): PipelineLayerConfig {
  return new LogParserPipeline({ layers }).layerConfig;
}

describe('layer configuration merging', () => {
  it('keeps every nested default when one switch is turned off', () => {
    const merged = layersOf({ dataPlane: { enabled: false } });
    const defaults = defaultPipelineConfig();

    expect(merged.dataPlane.enabled).toBe(false);
    expect(merged.dataPlane.templateEnrichment).toEqual(defaults.dataPlane.templateEnrichment);
    expect(merged.dataPlane.eventSeparation).toEqual(defaults.dataPlane.eventSeparation);
    expect(merged.controlPlane).toEqual(defaults.controlPlane);
  });

  it('merges at the third level without dropping its siblings', () => {
    const merged = layersOf({ controlPlane: { partitioning: { dbscan: { epsilon: 0.9 } } } });
    const defaults = defaultPipelineConfig();

    expect(merged.controlPlane.partitioning.dbscan.epsilon).toBe(0.9);
    expect(merged.controlPlane.partitioning.dbscan.minPoints).toBe(
      defaults.controlPlane.partitioning.dbscan.minPoints,
    );
    expect(merged.controlPlane.partitioning.method).toBe(defaults.controlPlane.partitioning.method);
  });

  it('returns the defaults when nothing is overridden', () => {
    expect(layersOf({})).toEqual(defaultPipelineConfig());
  });

  it('treats an undefined value as "leave the default alone"', () => {
    const merged = layersOf({ dataPlane: { drain: { simTh: undefined } } });

    expect(merged.dataPlane.drain.simTh).toBe(defaultPipelineConfig().dataPlane.drain.simTh);
  });

  it('carries a key the defaults do not have, instead of dropping it from JSON', () => {
    // A config that arrives from a file is not narrowed by the type. Dropping the
    // key silently would make the file lie about what the pipeline runs.
    const overridden = {
      dataPlane: { customSwitch: true },
    } as unknown as DeepPartial<PipelineLayerConfig>;
    const merged = layersOf(overridden) as unknown as Record<string, Record<string, unknown>>;

    expect(merged['dataPlane']?.['customSwitch']).toBe(true);
  });

  it('replaces rather than merges when a shape makes no sense', () => {
    // A config read from a file is not narrowed by the type. A position that is an
    // object in the defaults and a scalar in the file is the file's value, and the
    // reverse is the file's value too: merging a scalar into an object produces a
    // config that is neither.
    const scalarOverObject = layersOf({
      dataPlane: { templateEnrichment: true },
    } as unknown as DeepPartial<PipelineLayerConfig>);
    expect(scalarOverObject.dataPlane.templateEnrichment).toBe(true);

    const objectOverScalar = layersOf({
      dataPlane: { enabled: { nested: true } },
    } as unknown as DeepPartial<PipelineLayerConfig>);
    expect(objectOverScalar.dataPlane.enabled).toEqual({ nested: true });

    const listOverNothing = layersOf({
      dataPlane: { customInclusions: ['a'] },
    } as unknown as DeepPartial<PipelineLayerConfig>);
    expect(
      (listOverNothing.dataPlane as unknown as Record<string, unknown>)['customInclusions'],
    ).toEqual(['a']);
  });

  it('uses the defaults when the pipeline is constructed with no options at all', () => {
    expect(new LogParserPipeline().layerConfig).toEqual(defaultPipelineConfig());
  });

  it('does not mutate the defaults it merged from', () => {
    const first = layersOf({ dataPlane: { enabled: false } });
    const second = layersOf({});
    expect(second.dataPlane.enabled).toBe(true);
    expect(first).not.toBe(second);
  });
});
