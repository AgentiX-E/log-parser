/**
 * The collapse licence, one gate at a time.
 *
 * Merging is the easy half; every defect this module has ever had was a merge it should
 * have refused, so the tests are written as refusals. Each case names the corpus that
 * paid for the gate — the numbers are in `SpanCollapse`'s header, and a test that loses
 * its refusal should read as a measured regression rather than a style disagreement.
 */
import { describe, expect, it } from 'vitest';
import {
  buildRunTemplate,
  findCollapseGroups,
  type ClusterShape,
} from '../../src/templating/SpanCollapse.js';

const tokens = (text: string): string[] => text.split(' ');

/** One cluster, as the pipeline would describe it. */
function shape(
  clusterId: number,
  template: string,
  size: number,
  lines: readonly string[] = [],
): ClusterShape {
  return { clusterId, size, tokens: tokens(template), lines };
}

/** The Proxifier close event, split by rendered width exactly as Drain splits it. */
function proxifierFamily(): ClusterShape[] {
  const narrow = '<*> close, <*> bytes sent, <*> bytes received, lifetime <*>';
  const wideSent = '<*> close, <*> bytes ( <*> KB ) sent, <*> bytes received, lifetime <*>';
  const wideBoth =
    '<*> close, <*> bytes ( <*> KB ) sent, <*> bytes ( <*> KB ) received, lifetime <*>';
  return [
    shape(1, narrow, 300, ['h:1 close, 0 bytes sent, 0 bytes received, lifetime 00:01']),
    shape(2, wideSent, 200, [
      'h:1 close, 1,024 bytes (1 KB) sent, 0 bytes received, lifetime 0:01',
    ]),
    shape(3, wideBoth, 150, [
      'h:1 close, 1,024 bytes (1 KB) sent, 1 KB (1,024 bytes) received, lifetime 0:01',
    ]),
  ];
}

describe('findCollapseGroups', () => {
  it('merges a width family into one run template', () => {
    const groups = findCollapseGroups(proxifierFamily());
    expect(groups).toHaveLength(1);
    expect(groups[0]!.template).toBe(
      '<*> close, <*> bytes <+> sent, <*> bytes <+> received, lifetime <*>',
    );
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3]);
  });

  it('adopts a cluster the licence could not reach but the template covers', () => {
    // Proxifier spells one host in upper case, which `HOSTNAME` refuses by design, so
    // that cluster's template is already the abstract form — nothing to align, nothing to
    // merge — yet its lines are this event rendered once more.
    const uppercase = shape(4, '<*> close, <*> bytes sent, <*> bytes received, lifetime <*>', 1, [
      'BAYMSGR2012806:5070 close, 0 bytes sent, 0 bytes received, lifetime 00:01',
    ]);
    const groups = findCollapseGroups([...proxifierFamily(), uppercase]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3]);
    expect(groups[0]!.adopted).toEqual([4]);
  });

  it('refuses to adopt a cluster whose lines the template does not admit', () => {
    const other = shape(5, '<*> close, <*> bytes sent, <*> bytes received, lifetime <*>', 1, [
      'h:1 close, 0 bytes sent, 0 bytes received, lifetime 00:01 and then a long tail',
    ]);
    const groups = findCollapseGroups([...proxifierFamily(), other]);
    expect(groups[0]!.adopted).toEqual([]);
  });

  it('refuses to adopt a cluster without enough literal agreement', () => {
    const distant = shape(6, 'close, lifetime <*>', 1, ['close, lifetime 00:01']);
    const groups = findCollapseGroups([...proxifierFamily(), distant]);
    expect(groups[0]!.adopted).not.toContain(6);
  });

  it('does not adopt through an empty sample', () => {
    const unread = shape(7, '<*> close, <*> bytes sent, <*> bytes received, lifetime <*>', 1);
    const groups = findCollapseGroups([...proxifierFamily(), unread]);
    expect(groups[0]!.adopted).not.toContain(7);
  });

  it('refuses two templates with nothing in common', () => {
    const groups = findCollapseGroups(
      [
        shape(1, 'alpha beta gamma', 5),
        shape(2, 'delta epsilon zeta', 5),
        shape(3, 'eta theta iota', 5),
      ],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses a merge that adds a word', () => {
    // BGL: `ciod: … : <*> <*> <*>` against `ciod: … : Permission denied` is a different
    // event, and absorbing the wording cost 1.0pp of FTA.
    const groups = findCollapseGroups(
      [shape(1, 'ciod tag : <*> <*> <*>', 10), shape(2, 'ciod tag : Permission denied', 10)],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses a span that opens with a field name', () => {
    // OpenSSH: absorbing `user=<*>` after `rhost=<*>` fuses two annotated events.
    const groups = findCollapseGroups(
      [
        shape(1, 'session opened uid=<*> rhost=<*> done', 10),
        shape(2, 'session opened uid=<*> done', 10),
      ],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses a same-width swap that loses a literal frame', () => {
    // Proxifier: `<*>:<*>` against `<*>` drops the colon and cost 0.9pp of PA. Three
    // anchors are needed for the pair to reach the frame check at all.
    const groups = findCollapseGroups(
      [shape(1, 'proxy peer <*>:<*> opened now', 10), shape(2, 'proxy peer <*> opened now', 10)],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses an insertion of one token as a width change', () => {
    // A rendered width repeats; a single inserted token is a field the event does not
    // always carry, and treating it as a run would let any one-token insertion merge.
    const groups = findCollapseGroups(
      [shape(1, 'worker admitted job done', 10), shape(2, 'worker admitted job queued done', 10)],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses a leading run', () => {
    const groups = findCollapseGroups(
      [shape(1, 'alpha beta gamma delta', 10), shape(2, 'alpha beta gamma delta epsilon zeta', 10)],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('refuses a run longer than the ceiling', () => {
    const groups = findCollapseGroups(
      [
        shape(1, 'alpha <*> beta gamma delta', 10),
        shape(2, 'alpha <*> one two three four five beta gamma delta', 10),
      ],
      { minFamily: 2 },
    );
    expect(groups).toEqual([]);
  });

  it('merges a pair once the family floor is lowered', () => {
    // The control for the refusals above: the same shape of input, licensed.
    const groups = findCollapseGroups(
      [
        shape(1, 'proxy <*> bytes <*> opened', 10, ['proxy 1 bytes opened']),
        shape(2, 'proxy <*> bytes ( <*> KB ) <*> opened', 10, ['proxy 1 bytes ( 2 KB ) opened']),
      ],
      { minFamily: 2 },
    );
    expect(groups).toHaveLength(1);
    // The `<*>` after the field name stays: the run only covers what the wider rendering
    // added, never an anchor the reference already had.
    expect(groups[0]!.template).toBe('proxy <*> bytes <+> <*> opened');
  });

  it('merges a same-width swap between two values', () => {
    // Drain types the same position differently because the values mask differently —
    // `<IP>` and `<NUM>` are one field, and the annotation writes both as `<*>`.
    const groups = findCollapseGroups(
      [shape(1, 'worker pulled <NUM> tasks', 10), shape(2, 'worker pulled <IP> tasks', 10)],
      { minFamily: 2 },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.template).toBe('worker pulled <*> tasks');
  });

  it('treats one pair as a coincidence, not a rendering', () => {
    // Linux annotates `PCI: Probing PCI hardware` and `… (bus <*>)` as two events; they
    // differ by an optional parenthetical exactly like a rendered width does.
    const pair = [
      shape(1, 'PCI : Probing PCI hardware', 400, ['PCI: Probing PCI hardware']),
      shape(2, 'PCI : Probing PCI hardware ( bus <*> )', 200, [
        'PCI: Probing PCI hardware (bus 00)',
      ]),
    ];
    expect(findCollapseGroups(pair)).toEqual([]);
  });

  it('ignores empty templates', () => {
    const groups = findCollapseGroups([...proxifierFamily(), shape(9, '', 1)], { minFamily: 3 });
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3]);
  });

  it('returns nothing when there are fewer clusters than a family needs', () => {
    expect(findCollapseGroups([shape(1, 'a b c', 1)])).toEqual([]);
  });

  it('orders groups largest first', () => {
    const smaller = [
      shape(11, 'alpha beta <*> gamma', 40, ['alpha beta 1 gamma']),
      shape(12, 'alpha beta <*> ( <*> KB ) gamma', 30, ['alpha beta 1 ( 2 KB ) gamma']),
      shape(13, 'alpha beta ( <*> KB ) <*> gamma', 20, ['alpha beta ( 2 KB ) 1 gamma']),
    ];
    const larger = [
      ...proxifierFamily(),
      shape(4, '<*> close, <*> bytes ( <*> ) sent, <*> bytes received, lifetime <*>', 90, [
        'h:1 close, 0 bytes ( ) sent, 0 bytes received, lifetime 00:01',
      ]),
    ];
    const groups = findCollapseGroups([...smaller, ...larger]);
    expect(groups.map((group) => group.clusterIds.length)).toEqual([4, 3]);
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3, 4]);
  });

  it('aligns from the narrowest member, whichever cluster is largest', () => {
    // The widest cluster holds two rendered widths at once, so aligning from it would be
    // a deletion longer than the run ceiling — and a family that most needs collapsing
    // would be the one refused.
    const [narrow, wideSent, wideBoth] = proxifierFamily();
    const groups = findCollapseGroups([
      { ...narrow!, size: 10 },
      { ...wideSent!, size: 20 },
      { ...wideBoth!, size: 30 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3]);
    expect(groups[0]!.template).toBe(
      '<*> close, <*> bytes <+> sent, <*> bytes <+> received, lifetime <*>',
    );
  });

  it('refuses a family whose widest member cannot reach any other', () => {
    // A union-of-widths cluster can be further from each member than any two members are
    // from each other. The component exists, but no template covers it, so there is no
    // event to write.
    const groups = findCollapseGroups([
      shape(1, 'x <*> ( <*> KB ) y', 10, ['x 1 ( 2 KB ) y']),
      shape(2, 'x <*> ( <*> KB ) ( <*> MB ) y', 20, ['x 1 ( 2 KB ) ( 3 MB ) y']),
      shape(3, 'x <*> ( <*> KB ) ( <*> MB ) ( <*> GB ) y', 30, [
        'x 1 ( 2 KB ) ( 3 MB ) ( 4 GB ) y',
      ]),
    ]);
    expect(groups).toEqual([]);
  });

  it('is deterministic', () => {
    const shapes = proxifierFamily();
    expect(findCollapseGroups(shapes)).toEqual(findCollapseGroups(shapes));
  });

  it('collapses a list of values however long it is', () => {
    // HDFS queues `to delete blk_1` on one line and ninety-nine blocks on another. The
    // annotation writes `to delete <*>` for both, and Drain files them by width: 6, 14 and
    // 105 tokens. A list has no length the annotation respects, so the run ceiling must not
    // apply — and nothing is at risk in lifting it, because there is no word in the span to
    // absorb.
    const wide = Array<string>(99).fill('<BLOCK_ID>').join(' ');
    const eight = Array<string>(8).fill('<BLOCK_ID>').join(' ');
    const groups = findCollapseGroups([
      shape(1, 'BLOCK* ask <IP>:<NUM> to delete <BLOCK_ID>', 2),
      shape(2, `BLOCK* ask <IP>:<NUM> to delete ${eight}`, 2),
      shape(3, `BLOCK* ask <IP>:<NUM> to delete ${wide}`, 2),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.template).toBe('BLOCK* ask <IP>:<NUM> to delete <+>');
    expect(groups[0]!.clusterIds).toEqual([1, 2, 3]);
  });

  it('refuses that list when the exemption is switched off', () => {
    const wide = Array<string>(99).fill('<BLOCK_ID>').join(' ');
    const eight = Array<string>(8).fill('<BLOCK_ID>').join(' ');
    const groups = findCollapseGroups(
      [
        shape(1, 'BLOCK* ask <IP>:<NUM> to delete <BLOCK_ID>', 2),
        shape(2, `BLOCK* ask <IP>:<NUM> to delete ${eight}`, 2),
        shape(3, `BLOCK* ask <IP>:<NUM> to delete ${wide}`, 2),
      ],
      { unboundedValueRun: false },
    );
    expect(groups).toEqual([]);
  });

  it('still refuses a long span that carries a word', () => {
    // The exemption is about *lists*. A span with wording in it is a field the event
    // names, and the ceiling keeps it out however few words it has — one word clears
    // `maxWords`, so only the run ceiling stands between this family and a merge.
    const wide = Array<string>(8).fill('<NUM>').join(' ');
    const groups = findCollapseGroups([
      shape(1, 'device reported', 10),
      shape(2, `device ${wide} reading reported`, 10),
      shape(3, `device ${wide} reading reported`, 10),
    ]);
    expect(groups).toEqual([]);
  });
});

describe('buildRunTemplate', () => {
  const reference = tokens('a b c d e');

  it('leaves a reference with no spans alone', () => {
    expect(buildRunTemplate(reference, [])).toBe('a b c d e');
  });

  it('writes a wildcard for a one-token span', () => {
    expect(buildRunTemplate(reference, [[{ start: 1, end: 2, width: 1 }]])).toBe('a <*> c d e');
  });

  it('writes a run for a wider span', () => {
    expect(buildRunTemplate(reference, [[{ start: 1, end: 2, width: 3 }]])).toBe('a <+> c d e');
  });

  it('lets a run absorb the bare value beside it', () => {
    // `to delete <NUM>` against `to delete <NUM> ×99` leaves the reference's own value
    // outside the gap, and a template that keeps it writes `<*> <*>` — two wildcards where
    // the annotation writes one. Nothing separates them, so they are one span.
    const hdfs = tokens('BLOCK* ask <NUM> to delete <NUM>');
    expect(buildRunTemplate(hdfs, [[{ start: 5, end: 5, width: 99, values: true }]])).toBe(
      'BLOCK* ask <NUM> to delete <+>',
    );
  });

  it('lets a run absorb a value that sits after an insertion gap', () => {
    const hdfs = tokens('BLOCK* ask <NUM> to delete <NUM>');
    expect(buildRunTemplate(hdfs, [[{ start: 5, end: 6, width: 99, values: true }]])).toBe(
      'BLOCK* ask <NUM> to delete <+>',
    );
  });

  it('keeps a framed value out of the run', () => {
    // `<*>:<*>` is a value with a colon in it. Absorbing it into a run would drop the
    // colon the event keeps, which is the defect the same-width swap already refuses.
    const framed = tokens('src <*>:<*> <NUM>');
    expect(buildRunTemplate(framed, [[{ start: 2, end: 3, width: 9, values: true }]])).toBe(
      'src <*>:<*> <+>',
    );
  });

  it('does not let a one-token wildcard absorb its neighbour', () => {
    // A collapse of two adjacent wildcards is not this mechanism: it was measured across
    // the corpora at PA 88.83 → 86.83 and refused.
    const pair = tokens('a <NUM> <NUM> c');
    expect(buildRunTemplate(pair, [[{ start: 2, end: 3, width: 1 }]])).toBe('a <NUM> <*> c');
  });

  it('keeps the reference value when absorption is switched off', () => {
    const hdfs = tokens('BLOCK* ask <NUM> to delete <NUM>');
    expect(
      buildRunTemplate(hdfs, [[{ start: 5, end: 5, width: 99, values: true }]], {
        absorbLeadingValues: false,
      }),
    ).toBe('BLOCK* ask <NUM> to delete <+> <NUM>');
  });

  it('writes a run where the reference has nothing', () => {
    expect(buildRunTemplate(reference, [[{ start: 2, end: 2, width: 2 }]])).toBe('a b <+> c d e');
  });

  it('merges nested spans into the wider one', () => {
    const spans = [
      [
        { start: 1, end: 2, width: 3 },
        { start: 1, end: 2, width: 2 },
      ],
    ];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> c d e');
  });

  it('de-duplicates the same span reported by two members', () => {
    const spans = [[{ start: 1, end: 2, width: 2 }], [{ start: 1, end: 2, width: 2 }]];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> c d e');
  });

  it('keeps partially overlapping spans from writing twice', () => {
    const spans = [[{ start: 1, end: 3, width: 2 }], [{ start: 2, end: 4, width: 2 }]];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> d e');
  });

  it('sorts spans given out of order', () => {
    const spans = [
      [
        { start: 3, end: 4, width: 2 },
        { start: 1, end: 2, width: 2 },
      ],
    ];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> c <+> e');
  });

  it('keeps one copy of a span the family reports twice', () => {
    // Two spellings can yield the same gap; writing it twice would splice the template.
    const spans = [
      [{ start: 1, end: 3, width: 2 }],
      [{ start: 1, end: 3, width: 2 }],
      [{ start: 1, end: 4, width: 3 }],
    ];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> e');
  });

  it('drops a span nested inside one that starts at the same place', () => {
    const spans = [[{ start: 1, end: 3, width: 2 }], [{ start: 1, end: 4, width: 3 }]];
    expect(buildRunTemplate(reference, spans)).toBe('a <+> e');
  });

  it('handles a span that reaches the end of the reference', () => {
    expect(buildRunTemplate(reference, [[{ start: 3, end: 5, width: 2 }]])).toBe('a b c <+>');
  });
});
