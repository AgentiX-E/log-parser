/**
 * Literal variance — a position two members spell differently is a value.
 *
 * The rule exists because a cluster's template can contradict its own members: Drain
 * groups by similarity, so a line joins a cluster whose literal at one position is a
 * different spelling, and then every tier refuses that line when it is read back. The
 * full Spark log has 33,947 such lines.
 */
import { describe, it, expect } from 'vitest';
import {
  VarianceLedger,
  divergences,
  mergeNames,
  skeleton,
  widened,
} from '../../src/pipeline/literalVariance.js';

describe('divergences', () => {
  it('names a literal that two members spell differently', () => {
    const template = ['INFO', 'stored', 'as', 'bytes', 'in', 'memory', '5.2', 'MB', 'free'];
    const members = [
      ['INFO', 'stored', 'as', 'bytes', 'in', 'memory', '5.2', 'MB', 'free'],
      ['INFO', 'stored', 'as', 'bytes', 'in', 'memory', '5.2', 'GB', 'free'],
      ['INFO', 'stored', 'as', 'bytes', 'in', 'memory', '5.2', 'GB', 'free'],
    ];

    expect(divergences(template, members)).toEqual([
      { position: 7, token: '<*>', literal: true, values: ['MB', 'GB'] },
    ]);
  });

  it('leaves a literal one member contradicts, because one is a line and two are a field', () => {
    const template = ['session', 'opened', 'for', 'user', 'root'];
    const members = [
      ['session', 'opened', 'for', 'user', 'root'],
      ['session', 'opened', 'for', 'user', 'admin'],
    ];

    expect(divergences(template, members)).toEqual([]);
  });

  it('counts a spelling seen by the quorum even when it is the only dissent', () => {
    const template = ['level', 'INFO', 'ready'];
    const members = [
      ['level', 'INFO', 'ready'],
      ['level', 'WARN', 'ready'],
      ['level', 'WARN', 'ready'],
    ];

    expect(divergences(template, members)).toEqual([
      { position: 1, token: '<*>', literal: true, values: ['INFO', 'WARN'] },
    ]);
  });

  it('never widens a position the template already reads as a value', () => {
    const template = ['disk', '<NUM>', 'percent'];
    const members = [
      ['disk', '10', 'percent'],
      ['disk', '20', 'percent'],
      ['disk', '<NUM>', 'percent'],
    ];

    expect(divergences(template, members)).toEqual([]);
  });

  it('ignores a member of a different width instead of counting it as dissent', () => {
    const template = ['alpha', 'beta', 'gamma'];
    const members = [
      ['alpha', 'beta', 'gamma'],
      ['alpha', 'beta'],
      ['alpha', 'beta', 'gamma', 'delta'],
    ];

    expect(divergences(template, members)).toEqual([]);
  });

  it('reports positions in order and keeps the spellings in first-seen order', () => {
    const template = ['a', 'x', 'b', 'y'];
    const members = [
      ['a', 'p', 'b', 'q'],
      ['a', 'r', 'b', 'q'],
      ['a', 'p', 'b', 's'],
    ];

    expect(divergences(template, members)).toEqual([
      { position: 1, token: '<*>', literal: true, values: ['x', 'p', 'r'] },
      { position: 3, token: '<*>', literal: true, values: ['y', 'q', 's'] },
    ]);
  });

  it('caps the spellings it carries while still widening the position', () => {
    const template = ['key', 'one'];
    const members = [
      ['key', 'two'],
      ['key', 'three'],
      ['key', 'four'],
      ['key', 'five'],
    ];

    const [entry] = divergences(template, members, { maxValues: 3 });
    expect(entry?.position).toBe(1);
    expect(entry?.values).toEqual(['one', 'two', 'three']);
  });

  it('refuses a quorum below one, because zero would widen every literal', () => {
    expect(() => divergences(['a'], [['a']], { quorum: 0 })).toThrow(/quorum must be at least 1/);
  });

  it('refuses a spelling cap below one, because a claimed position would claim nothing', () => {
    // A literal is repaired by *claiming* the spellings the members wrote; a cap of zero
    // would leave the position read as a value with no rendering of its own, which is a
    // different (and wrong) answer rather than a stricter one.
    expect(() => divergences(['a'], [['a']], { maxValues: 0 })).toThrow(
      /maxValues must be at least 1/,
    );
  });

  it('reads nothing when there are no members', () => {
    expect(divergences(['alpha', 'beta'], [])).toEqual([]);
  });
});

describe('widened', () => {
  it('writes the wildcard at the named positions and leaves the rest alone', () => {
    expect(widened(['a', 'MB', 'b'], [1])).toEqual(['a', '<*>', 'b']);
  });

  it('ignores a position outside the template rather than growing it', () => {
    expect(widened(['a', 'b'], [5, -1])).toEqual(['a', 'b']);
  });
});

describe('a placeholder name the members contradict', () => {
  const shape = (token: string) => skeleton(token);

  it('reads the disagreed name as a value and keeps the literal structure', () => {
    // The chain names the same field two ways: a dotted bundle id is a host on one line
    // and an IP on another. Both are values, so the *name* is the only thing wrong.
    expect(mergeNames('<IP>:<NUM>', ['<IP>:<NUM>', '<HYPHEN_HOST>:<NUM>'])).toBe('<*>:<NUM>');
  });

  it('refuses tokens of different shapes, because that disagreement is structural', () => {
    expect(mergeNames('<IP>:<NUM>', ['<IP>', '<NUM>'])).toBeNull();
    expect(mergeNames('<IP>', ['storage.host'])).toBeNull();
  });

  it('keeps a name every member agrees with', () => {
    expect(mergeNames('<IP>:<NUM>', ['<IP>:<NUM>', '<IP>:<NUM>'])).toBe('<IP>:<NUM>');
  });

  it('names the position when two members read it differently', () => {
    const template = ['manager', '<IP>:<NUM>', 'up'];
    const members = [
      ['manager', '<IP>:<NUM>', 'up'],
      ['manager', '<HYPHEN_HOST>:<NUM>', 'up'],
      ['manager', '<HYPHEN_HOST>:<NUM>', 'up'],
    ];

    expect(divergences(template, members)).toEqual([
      { position: 1, token: '<*>:<NUM>', literal: false, values: [] },
    ]);
  });

  it('does not claim a name disagreement, because the line renders a mask token', () => {
    const [entry] = divergences(
      ['a', '<IP>:<NUM>'],
      [
        ['a', '<IP>:<NUM>'],
        ['a', '<HOST>:<NUM>'],
        ['a', '<HOST>:<NUM>'],
      ],
    );
    expect(entry?.literal).toBe(false);
    expect(entry?.values).toEqual([]);
  });

  it('leaves a bare placeholder alone, because it already admits the other name', () => {
    // `<IP>` reads any non-space run, so a member the chain called `<HOST>` is admitted by
    // the template as it stands. Rewriting the name would buy nothing and would spend the
    // type on every line that does satisfy it.
    expect(
      divergences(
        ['a', '<IP>'],
        [
          ['a', '<IP>'],
          ['a', '<HOST>'],
          ['a', '<HOST>'],
        ],
      ),
    ).toEqual([]);
  });

  it('reports a literal and a name at the same time, each with its own repair', () => {
    const template = ['level', 'INFO', '<IP>:<NUM>', 'MB'];
    const members = [
      ['level', 'INFO', '<IP>:<NUM>', 'MB'],
      ['level', 'WARN', '<HYPHEN_HOST>:<NUM>', 'GB'],
      ['level', 'WARN', '<HYPHEN_HOST>:<NUM>', 'GB'],
    ];

    expect(divergences(template, members)).toEqual([
      { position: 1, token: '<*>', literal: true, values: ['INFO', 'WARN'] },
      { position: 2, token: '<*>:<NUM>', literal: false, values: [] },
      { position: 3, token: '<*>', literal: true, values: ['MB', 'GB'] },
    ]);
  });

  it('reads a framed token whose frame differs as one value wearing two names', () => {
    // `omsad32[<NUM>]:` and `foo[<NUM>]:` share a skeleton but not a frame, so no name
    // merge can repair them — the frame itself is the thing the members disagree about,
    // which makes the whole token the value (Thunderbird writes both spellings).
    expect(
      divergences(
        ['omsad32[<NUM>]:', 'started'],
        [
          ['omsad32[<NUM>]:', 'started'],
          ['foo[<NUM>]:', 'started'],
          ['foo[<NUM>]:', 'started'],
        ],
      ),
    ).toEqual([
      { position: 0, token: '<*>', literal: true, values: ['omsad32[<NUM>]:', 'foo[<NUM>]:'] },
    ]);
  });

  it('keeps the shape helper honest about literal text inside a token', () => {
    expect(shape('tty=<*>')).toBe('tty=<*>');
    expect(shape('bytes<*>sent')).toBe('bytes<*>sent');
  });
});

describe('widened with replacements', () => {
  it('uses the replacement token when one is given for a position', () => {
    const replacements = new Map([[1, '<*>:<NUM>']]);
    expect(widened(['a', '<IP>:<NUM>', 'b'], [1], replacements)).toEqual(['a', '<*>:<NUM>', 'b']);
  });

  it('falls back to the bare wildcard when no replacement is given', () => {
    expect(widened(['a', 'MB'], [1], new Map())).toEqual(['a', '<*>']);
  });
});

describe('VarianceLedger serialization', () => {
  it('keeps a partially accumulated quorum across a round trip', () => {
    const ledger = new VarianceLedger(['a', 'MB', 'b'], { quorum: 2, maxValues: 4 });
    ledger.observe(['a', 'GB', 'c']);
    expect(ledger.settled()).toEqual([]);

    const restored = VarianceLedger.fromJSON(JSON.parse(JSON.stringify(ledger.toJSON())))!;
    expect(restored).not.toBeNull();
    expect(restored.toJSON().columns.map(([position]) => position)).toEqual([1, 2]);
    restored.observe(['a', 'GB', 'c']);

    expect(restored.settled()).toEqual([
      { position: 1, token: '<*>', literal: true, values: ['MB', 'GB'] },
      { position: 2, token: '<*>', literal: true, values: ['b', 'c'] },
    ]);
    expect(ledger.observe(['a', 'GB', 'c'])).toBe(true);
    expect(ledger.settled()).toEqual(restored.settled());
  });

  it('rejects malformed ledger states instead of throwing', () => {
    const refuse = (value: unknown) => expect(VarianceLedger.fromJSON(value)).toBeNull();
    refuse(null);
    refuse([]);
    refuse({ current: 'a', quorum: 2, maxValues: 4, columns: [] });
    refuse({ current: ['a'], quorum: 0, maxValues: 4, columns: [] });
    refuse({ current: ['a'], quorum: 2, maxValues: 0, columns: [] });
    refuse({ current: ['a'], quorum: 2, maxValues: 4, columns: 'bad' });
    refuse({ current: ['a'], quorum: 2, maxValues: 4, columns: [[0, null]] });
    refuse({
      current: ['a'],
      quorum: 2,
      maxValues: 4,
      columns: [[-1, { dissent: 1, values: ['x'] }]],
    });
    refuse({
      current: ['a'],
      quorum: 2,
      maxValues: 4,
      columns: [[5, { dissent: 1, values: ['x'] }]],
    });
    refuse({
      current: ['a'],
      quorum: 2,
      maxValues: 4,
      columns: [[0, { dissent: 0, values: ['x'] }]],
    });
    refuse({ current: ['a'], quorum: 2, maxValues: 4, columns: [[0, { dissent: 1, values: [] }]] });
    refuse({ current: ['a'], quorum: 2, maxValues: 4, columns: [['x']] });
    expect(
      VarianceLedger.fromJSON({ current: ['a'], quorum: 1, maxValues: 1, columns: [] }),
    ).not.toBeNull();
  });
});

describe('variance ledger — capped value lists', () => {
  it('widens a divergent placeholder name even when only one spelling is kept', () => {
    const template = ['connect', 'port:<NUM>'];
    const members = [
      ['connect', 'port:<NUM>'],
      ['connect', 'port:<IP>'],
      ['connect', 'port:<IP>'],
    ];

    expect(divergences(template, members, { quorum: 2, maxValues: 1 })).toEqual([
      { position: 1, token: 'port:<*>', literal: false, values: [] },
    ]);
  });

  it('widens a divergent literal when only one spelling is kept', () => {
    const template = ['stored', 'MB'];
    const members = [
      ['stored', 'MB'],
      ['stored', 'GB'],
      ['stored', 'GB'],
    ];

    const [divergence] = divergences(template, members, { quorum: 2, maxValues: 1 });
    expect(divergence).toMatchObject({ position: 1, token: '<*>', literal: true });
  });
});
