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

  it('separates on the one closed vocabulary when the other varying position is open', () => {
    // The OpenSSH shape: one method per line, one user name per line. The user name has 52
    // spellings — a value — while the method is a two-word vocabulary, so the method is the
    // only position that can be a discriminator.
    const log = (method: string, user: string): string =>
      `Failed ${method} for invalid user ${user} from 10.0.0.7 port 52311 ssh2`;
    const users = Array.from({ length: 12 }, (_unused, index) => `user${index}`);
    const lines = [...users.map((user) => log('password', user)), log('none', 'user0')];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(log('password', 'user3'))?.abstractTemplate).toContain('Failed password');
    expect(run.match(log('none', 'user0'))?.abstractTemplate).toContain('Failed none');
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

  it('separates on one value that is seen once, because one line is not evidence', () => {
    // The Windows shape: 608 lines name one client, one line names another. The floor
    // exists to stop a *distribution* being called a discriminator; a single sighting is
    // the opposite of a distribution, and refusing it costs every other line its
    // literal.
    const lines = [
      ...Array.from(
        { length: 12 },
        () => 'Session: 3f2a_1 initialized by client WindowsUpdateAgent.',
      ),
      'Session: 3f2a_1 initialized by client SPP.',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('WindowsUpdateAgent.');
    expect(run.match(lines[12]!)?.abstractTemplate).toContain(' SPP.');
  });

  it('still refuses a value seen twice, which is a distribution and not an outlier', () => {
    // One singleton is admissible; a value with a peer is not. `shard b` twice is a
    // small vocabulary the log really uses, and splitting there costs the eight lines
    // that agree.
    const lines = [
      ...Array.from({ length: 8 }, () => 'shard a replied ok'),
      ...Array.from({ length: 2 }, () => 'shard b replied ok'),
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
