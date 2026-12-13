/**
 * A quantity is one value, and the unit proves it.
 *
 * Spark writes `(estimated size 5.2 KB, free 5.2 KB)` and `(… 93.0 B, …)` in one cluster,
 * and the annotation covers the number *and* the unit with one wildcard while keeping the
 * comma: `(estimated size <*>, free <*>)`. No fixed-width template can say that, because
 * the field is narrower than the line — the run placeholder's whole reason to exist.
 *
 * These tests pin the licence and its prices:
 *
 * - the unit must *drift* inside the cluster before the number and unit are one value;
 * - once it drifts, the sibling quantity that happens to hold kilobytes on every line is
 *   read the same way (it is the same field, with an unlucky sample);
 * - a unit every member spells the same way stays literal text — OpenStack's
 *   `memory <*> MB` is a field label, and reading it away costs 168 lines;
 * - a run template is never rewritten from this evidence, because its positions do not
 *   map onto the line's tokens (Proxifier's 947-line close event).
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { toAbstractTemplate } from '../../src/templating/TemplateCanonicalizer.js';

const SPARK = (block: string, storage: string, size: string, free: string): string =>
  `Block ${block} stored as ${storage} in memory (estimated size ${size}, free ${free})`;

function pipeline(measuredUnits = true): LogParserPipeline {
  return new LogParserPipeline({
    drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
    layers: { dataPlane: { measuredUnits: { enabled: measuredUnits } } },
  });
}

/** A cluster whose two fields are `bytes`/`values` and `KB`/`B`, exactly as Spark is. */
const SPARK_LINES = [
  ...Array.from({ length: 6 }, (_unused, index) =>
    SPARK(`rdd_2_${index}`, 'bytes', '93.0 B', '317.1 KB'),
  ),
  ...Array.from({ length: 6 }, (_unused, index) =>
    SPARK(`rdd_3_${index}`, 'values', '8.8 KB', '14.0 KB'),
  ),
];

describe('LogParserPipeline — measured units', () => {
  it('reads a quantity the members spell with different units as one value', () => {
    const run = pipeline();
    run.parseBatch(SPARK_LINES);

    expect(run.match(SPARK('rdd_9_9', 'bytes', '93.0 B', '317.1 KB'))?.abstractTemplate).toBe(
      'Block <*> stored as bytes in memory (estimated size <*>, free <*>)',
    );
    expect(run.match(SPARK('rdd_9_9', 'values', '8.8 KB', '14.0 KB'))?.abstractTemplate).toBe(
      'Block <*> stored as values in memory (estimated size <*>, free <*>)',
    );
  });

  it('reads the sibling quantity the same way, although its unit never drifts', () => {
    const run = pipeline();
    run.parseBatch(SPARK_LINES);

    // `free` is kilobytes on every member. Once `size` proves that this event renders a
    // quantity as number-plus-unit, `free` is the same field with an unlucky sample.
    expect(run.match(SPARK('rdd_9_9', 'bytes', '93.0 B', '317.1 KB'))?.template).toContain(
      'free <+>)',
    );
  });

  it('keeps a unit literal when every member agrees on it', () => {
    const lines = Array.from(
      { length: 12 },
      (_unused, index) =>
        `[instance: 96abccce-8d1f-4e07-b6d1-4b2ab87e23b4] Total memory: ${index} MB, used: ${index} MB`,
    );
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.match(lines[0]!)?.abstractTemplate).toBe(
      '[instance: <*>] Total memory: <*> MB, used: <*> MB',
    );
  });

  it('moves nothing when the licence is switched off', () => {
    const run = pipeline(false);
    run.parseBatch(SPARK_LINES);

    expect(run.match(SPARK('rdd_9_9', 'bytes', '93.0 B', '317.1 KB'))?.abstractTemplate).not.toBe(
      'Block <*> stored as bytes in memory (estimated size <*>, free <*>)',
    );
  });

  it('leaves a run template alone, even when the cluster has other evidence', () => {
    // A cluster can hold both answers at once: a quantity whose unit drifts, and a width
    // family span collapse merged into one run template. The run template is *narrower*
    // than its lines, so its positions do not map onto a line's tokens — rewriting it
    // from the unit record puts back the per-width template collapse exists to replace,
    // and Proxifier's 947-line close event loses its grouping when that happens.
    const unit = (index: number): string => (index % 2 === 0 ? '1.0 KB' : '900 B');
    const lines = [
      ...Array.from(
        { length: 10 },
        (_unused, index) => `proxy:5070 close, 0 bytes sent, lifetime 00:01 size ${unit(index)}`,
      ),
      ...Array.from(
        { length: 6 },
        (_unused, index) =>
          `proxy:5070 close, 1190 bytes (1.16 KB) sent, lifetime 00:01 size ${unit(index)}`,
      ),
      ...Array.from(
        { length: 6 },
        (_unused, index) =>
          `proxy:5070 close, 1190 bytes (1.16 KB) sent, lifetime 00:01 (aux 2) size ${unit(index)}`,
      ),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.spanFamilies).toBeGreaterThan(0);
    expect(run.stats.eventsSeparated).toBe(0);
    // The run is still the answer, and it is the shape the annotation writes.
    expect(run.match(lines[0]!)?.template).toContain('<+>');
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('bytes <*> sent');
  });

  it('abstracts the run and the frame it carries to the annotation notation', () => {
    // The string scoring reads has to be the one the annotation writes: `<*>,`.
    expect(toAbstractTemplate('size <+>, free <+>)')).toBe('size <*>, free <*>)');
  });
});
