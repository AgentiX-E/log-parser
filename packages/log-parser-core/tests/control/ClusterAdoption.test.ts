/**
 * Per-cluster adoption — the rule that keeps a model answer from collapsing
 * events it does not describe.
 *
 * Every case here is derived from the first hybrid readback, where whole-partition
 * adoption cost 14.4pp on HDFS: the model is asked to answer for a *partition*,
 * but a partition is a similarity guess, and two clusters in one partition are not
 * necessarily one event.
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_PLACEHOLDER_LEXICON } from '../../src/templating/PlaceholderLexicon.js';
import { collidesWithEvent, selectAdoptionTargets } from '../../src/control/ClusterAdoption.js';

const evidence = [
  { clusterId: 1, members: ['disk read 10 bytes', 'disk read 20 bytes'] },
  { clusterId: 2, members: ['disk wrote 10 bytes'] },
];

describe('selectAdoptionTargets', () => {
  it('adopts a cluster whose every member the template accounts for', () => {
    expect(selectAdoptionTargets('disk read <*> bytes', evidence)).toEqual([1]);
  });

  it('refuses a cluster with one member outside the template', () => {
    expect(selectAdoptionTargets('disk read <*> bytes', evidence)).not.toContain(2);
  });

  it('adopts every cluster a general template genuinely covers', () => {
    expect(selectAdoptionTargets('disk <*> <*> bytes', evidence)).toEqual([1, 2]);
  });

  it('refuses a cluster with no recorded evidence', () => {
    expect(selectAdoptionTargets('disk <*> <*> bytes', [{ clusterId: 3, members: [] }])).toEqual(
      [],
    );
  });

  it('respects placeholder types', () => {
    const isolated = [{ clusterId: 7, members: ['from 10.0.0.1 port 80'] }];
    expect(selectAdoptionTargets('from <IP> port <NUM>', isolated)).toEqual([7]);
    expect(selectAdoptionTargets('from <*> port <*>', isolated)).toEqual([7]);
    expect(selectAdoptionTargets('to <IP> port <NUM>', isolated)).toEqual([]);
  });

  it('anchors the match, so a template cannot adopt on a prefix', () => {
    const prefixOnly = [{ clusterId: 9, members: ['alpha beta gamma'] }];
    expect(selectAdoptionTargets('alpha beta', prefixOnly)).toEqual([]);
  });

  it('never adopts from an empty or whitespace template', () => {
    expect(selectAdoptionTargets('', evidence)).toEqual([]);
    expect(selectAdoptionTargets('   ', evidence)).toEqual([]);
  });

  it('preserves input order when several clusters qualify', () => {
    const ordered = [
      { clusterId: 5, members: ['a b'] },
      { clusterId: 4, members: ['a b'] },
    ];
    expect(selectAdoptionTargets('a b', ordered)).toEqual([5, 4]);
  });
});

describe('collidesWithEvent', () => {
  const tokenize = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);
  const shapes = [
    { clusterId: 1, tokens: ['received', 'block', 'blk_<*>', 'of', 'size', '<*>'] },
    { clusterId: 2, tokens: ['received', 'packet', '<*>', 'of', 'size', '<*>'] },
  ];

  it('reports a collision when the proposal swallows a sibling event', () => {
    // `received <*> <*> of size <*>` matches cluster 2's shape position by position.
    expect(collidesWithEvent('received <*> <*> of size <*>', tokenize, shapes, 1)).toBe(true);
  });

  it('does not report a collision with the cluster the answer is for', () => {
    // Cluster 1's own shape is a collision by construction; selfId excludes it.
    expect(collidesWithEvent('received block <*> of size <*>', tokenize, shapes, 1)).toBe(false);
  });

  it("reports a collision when the answer is already another cluster's template", () => {
    // The strongest collision, and the one that was missing. Review writes a
    // template *into* cluster 9 without aliasing it, so adopting cluster 2's exact
    // template leaves two clusters with one template: aggregation cannot tell the
    // two events apart and loses both. The old rule required the shapes to differ,
    // on the reasoning that "adopting a template that already exists changes
    // nothing" — true for a global registry, false for a per-cluster write.
    expect(collidesWithEvent('received packet <*> of size <*>', tokenize, shapes, 9)).toBe(true);
  });

  it('treats a typed placeholder and a bare one at the same position as a collision', () => {
    // `size <*>` matches everything `size <NUM>` matches, so it swallows that
    // event whatever the two placeholders are called.
    const typed = [
      { clusterId: 1, tokens: ['size', '<*>'] },
      { clusterId: 2, tokens: ['size', '<NUM>'] },
    ];
    expect(collidesWithEvent('size <*>', tokenize, typed, 9)).toBe(true);
  });

  it('does not report a collision when the literals disagree', () => {
    expect(collidesWithEvent('sent block <*> of size <*>', tokenize, shapes, 9)).toBe(false);
  });

  it('ignores shapes of a different length', () => {
    expect(collidesWithEvent('received <*>', tokenize, shapes, 9)).toBe(false);
  });

  it('treats an empty answer as no collision', () => {
    expect(collidesWithEvent('', tokenize, shapes, 9)).toBe(false);
  });

  describe('placeholder vocabulary', () => {
    it('accepts a template whose placeholder is typed with a chain name', () => {
      // `BLOCK_ID` is what the default masking chain emits, and the removed compiler
      // did not know it: it escaped `<BLOCK_ID>` as literal text, so no HDFS cluster
      // could ever be adopted.
      const members = ['Received block blk_38865049064139660 of size 248 from 10.0.0.1'];
      expect(
        selectAdoptionTargets('Received block <BLOCK_ID> of size <NUM> from <IP>', [
          { clusterId: 4, members },
        ]),
      ).toEqual([4]);
    });

    it('accepts a template whose placeholder sits inside a token', () => {
      const members = ['IOAPIC (id[0x08] address[0xfec00000] gsi_base[0])'];
      expect(
        selectAdoptionTargets('IOAPIC (id[<HEX>] address[<HEX>] gsi_base[<NUM>])', [
          { clusterId: 5, members },
        ]),
      ).toEqual([5]);
    });

    it('accepts an indented member', () => {
      const members = ['    user alice logged in'];
      expect(selectAdoptionTargets('user <*> logged in', [{ clusterId: 6, members }])).toEqual([6]);
    });

    it('does not treat a literal angle run as a wildcard', () => {
      const members = ['at Thread.run(<init>)'];
      expect(selectAdoptionTargets('at Thread.run(<init>)', [{ clusterId: 7, members }])).toEqual([
        7,
      ]);
      expect(
        selectAdoptionTargets('at Thread.run(<init>)', [
          { clusterId: 7, members: ['at Thread.run(Thread.java:748)'] },
        ]),
      ).toEqual([]);
    });

    it('uses a supplied lexicon to recognise a caller-defined name', () => {
      const lexicon = DEFAULT_PLACEHOLDER_LEXICON.withNames(['ORDER_ID']);
      const members = ['order ord_00ff12ab shipped'];
      expect(
        selectAdoptionTargets('order <ORDER_ID> shipped', [{ clusterId: 8, members }], lexicon),
      ).toEqual([8]);
      // Without the lexicon the name is literal text, and the gate refuses — visible,
      // not silent, because the caller owns the vocabulary.
      expect(
        selectAdoptionTargets('order <ORDER_ID> shipped', [{ clusterId: 8, members }]),
      ).toEqual([]);
    });
  });
});
