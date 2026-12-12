/**
 * Event separation — one wildcard, several events.
 *
 * A cluster is built by similarity, and one differing token out of nine is 0.89: above
 * any threshold that still merges what should be merged. So statements that differ only
 * in one literal land in the same cluster, and Drain wildcards the literal that tells
 * them apart. These tests pin the rule that puts it back, and — more importantly — the
 * three conditions that keep it from splitting a value in two.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

const REQUEST = (method: string, path: string, status: number): string =>
  `10.11.10.1 "${method} /v2/aaa/servers/detail${path} HTTP/1.1" status: ${status} len: 1893 time: 0.2`;

function pipeline(enabled = true): LogParserPipeline {
  return new LogParserPipeline({
    drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
    layers: { dataPlane: { eventSeparation: { enabled } } },
  });
}

describe('LogParserPipeline — event separation', () => {
  it('keeps the literal one wildcard was standing for', () => {
    const lines = [
      ...Array.from({ length: 6 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('POST', '?all=true', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('DELETE', '/extra', 204)),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(REQUEST('GET', '', 200))?.abstractTemplate).toContain('"GET');
    expect(run.match(REQUEST('POST', '?all=true', 200))?.abstractTemplate).toContain('"POST');
    expect(run.match(REQUEST('DELETE', '/extra', 204))?.abstractTemplate).toContain('"DELETE');
  });

  it('leaves the cluster alone when separation is switched off', () => {
    const lines = [
      ...Array.from({ length: 6 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline(false);
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(REQUEST('GET', '', 200))?.abstractTemplate).not.toContain('"GET');
  });

  it('refuses a position whose values belong to a key', () => {
    const lines = ['A', 'B', 'C'].flatMap((type) =>
      Array.from(
        { length: 4 },
        (_unused, index) => `Processing the event EventType: TYPE_${type} at ${index}`,
      ),
    );
    const run = pipeline();
    run.parseBatch(lines);

    // `EventType: TYPE_A` is a value of a key, and the annotation wildcards it.
    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('<*>');
  });

  it('refuses a position that is not the only one varying', () => {
    const lines = Array.from(
      { length: 8 },
      (_unused, index) => `task ${index % 2} step ${index} done`,
    );
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('refuses a vocabulary too wide to be a discriminator', () => {
    const lines = Array.from({ length: 20 }, (_unused, index) => `shard ${index} replied ok`);
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('refuses a value that does not repeat enough to be trusted', () => {
    const lines = [
      ...Array.from({ length: 8 }, () => 'shard a replied ok'),
      'shard b replied ok',
      'shard c replied ok',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('keeps the wildcard for a spelling the cluster never showed', () => {
    const lines = [
      ...Array.from({ length: 5 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 5 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    // A method the cluster never held is still a wildcard: widening, not guessing.
    const unseen = run.match(REQUEST('PATCH', '', 200))?.abstractTemplate ?? '';
    expect(unseen).not.toContain('"PATCH');
  });

  it('is idempotent, so a second batch does not split again', () => {
    const lines = [
      ...Array.from({ length: 5 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 5 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline();
    run.parseBatch(lines);
    const first = run.match(lines[0]!)?.abstractTemplate;
    run.parseBatch(lines);
    expect(run.match(lines[0]!)?.abstractTemplate).toBe(first);
  });
});
