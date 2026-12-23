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
import {
  collidesWithEvent,
  isWidening,
  hasPlaceholder,
  opensSymbolicToken,
  selectAdoptionTargets,
} from '../../src/control/ClusterAdoption.js';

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

/**
 * Coverage is not enough on its own.
 *
 * The first hybrid readback answered with templates that were *narrower* than the
 * ones in force — `BLOCK* ask <*>:50010 to delete blk_<NUM> …` instead of
 * `BLOCK* ask <*>:<*> to delete <*> …` — and every one of them passed the coverage
 * gate, because a more specific template still matches the members it was derived
 * from. Writing them back replaced generalisation with literals, which is the one
 * direction that cannot help: the recorded members were the evidence, so their own
 * literals are always "covered".
 */
describe('widening-only adoption', () => {
  it('accepts a proposal that replaces a literal with a placeholder', () => {
    expect(isWidening('ask <*>:<*> to delete <*>', 'ask <*>:50010 to delete blk_<NUM>')).toBe(true);
  });

  it('refuses a proposal that replaces a placeholder with a literal', () => {
    expect(isWidening('ask <*>:50010 to delete blk_<NUM>', 'ask <*>:<*> to delete <*>')).toBe(
      false,
    );
  });

  it('treats a different placeholder at the same position as no change in generality', () => {
    expect(isWidening('from <IP> port <NUM>', 'from <*> port <*>')).toBe(true);
  });

  it('accepts an identical template, so a repeated answer is idempotent', () => {
    expect(isWidening('a <*> c', 'a <*> c')).toBe(true);
  });

  it('refuses a proposal that changes the token count', () => {
    expect(isWidening('a <*> c', 'a <*> b c')).toBe(false);
    expect(isWidening('a <*> b', 'a <*>')).toBe(false);
  });

  it('refuses a narrowing at any position, not only the first', () => {
    expect(isWidening('a 7 c', 'a <*> c')).toBe(false);
    expect(isWidening('a <*> 7', 'a <*> c')).toBe(false);
    expect(isWidening('a <*> c', 'a 7 c')).toBe(true);
  });

  it('refuses a token that adds literal text after a placeholder', () => {
    // The generality test matched the proposal's pattern against the current
    // template token as if it were concrete text: `<\S+>` consumed the `<` of
    // `<*>` so `<*>>.` appeared to cover `<*>.`, though it is narrower.
    expect(
      isWidening(
        'descriptor <ISBindingImageDescriptor: <*>>.',
        'descriptor <ISBindingImageDescriptor: <*>.',
      ),
    ).toBe(false);
  });

  it('refuses to widen a literal the masking chain does not read as a value', () => {
    const isValue = (literal: string): boolean => literal === '12345';
    expect(isWidening('overlap:<*>', 'overlap:false', undefined, isValue)).toBe(false);
    expect(isWidening('port <*>', 'port 12345', undefined, isValue)).toBe(true);
    expect(isWidening('a <*> c', 'a <*> c', undefined, isValue)).toBe(true);
    expect(isWidening('a <IP> c', 'a <*> c', undefined, isValue)).toBe(true);
  });

  it('refuses a wildcard that swallows literal separators between placeholders', () => {
    // The erased-literal test used substring containment, so the hyphens of
    // `network-vif-plugged:<*>-<*>-<*>-<*>-<*>` were "present" in the proposal's
    // `network-vif-plugged:` prefix and the collapsed `<*>` passed as a widening.
    // The separators are literal text and no value licence covers them.
    expect(
      isWidening(
        'network-vif-plugged:<*> for instance <*>',
        'network-vif-plugged:<*>-<*>-<*>-<*>-<*> for instance <*>',
        undefined,
        (literal) => /\d/.test(literal),
      ),
    ).toBe(false);
  });

  it('keeps a literal angle run and an unbalanced bracket as text', () => {
    // `<init>` is not a placeholder: widening the value inside it must compare the
    // remaining text literally, and an unclosed `<` stays part of the token.
    expect(isWidening('Thread.run(<*>)', 'Thread.run(<init>)', undefined, () => true)).toBe(true);
    expect(isWidening('<*>', '<foo')).toBe(true);
    expect(isWidening('<*>', '<foo', undefined, () => true)).toBe(true);
    expect(isWidening('<init>', 'x')).toBe(false);
    expect(opensSymbolicToken('a <*>', 'a')).toBe(false);
  });

  it('refuses to write a narrower answer into a cluster', () => {
    const disk = [
      {
        clusterId: 1,
        members: ['disk read 10 bytes', 'disk read 20 bytes'],
        currentTemplate: 'disk read <*> bytes',
      },
    ];
    expect(selectAdoptionTargets('disk read 10 bytes', disk)).toEqual([]);
    expect(selectAdoptionTargets('disk read <*> bytes', disk)).toEqual([1]);
  });

  it('keeps the coverage rule when no current template is supplied', () => {
    const disk = [{ clusterId: 1, members: ['disk read 10 bytes'] }];
    expect(selectAdoptionTargets('disk read 10 bytes', disk)).toEqual([1]);
  });

  it('judges each cluster against its own template, not a shared one', () => {
    const mixed = [
      { clusterId: 1, members: ['a 1'], currentTemplate: 'a <*>' },
      { clusterId: 2, members: ['a 1'], currentTemplate: 'a 1' },
    ];
    // `a 1` narrows cluster 1 and leaves cluster 2 unchanged.
    expect(selectAdoptionTargets('a 1', mixed)).toEqual([2]);
  });

  it('compiles placeholders with the lexicon of the data plane that wrote them', () => {
    const custom = DEFAULT_PLACEHOLDER_LEXICON.withNames(['ORDER_ID']);
    const orders = [
      { clusterId: 3, members: ['order A7 shipped'], currentTemplate: 'order <ORDER_ID> shipped' },
    ];
    expect(selectAdoptionTargets('order <ORDER_ID> shipped', orders, custom)).toEqual([3]);
    expect(selectAdoptionTargets('order A7 shipped', orders, custom)).toEqual([]);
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

  it('reports a collision when a framed placeholder covers a sibling literal', () => {
    // The frame keeps its key, but the placeholder still matches the sibling's
    // concrete token: adopting `port:<*>` for another cluster swallows the event
    // that writes `port:12345`.
    const framed = [{ clusterId: 1, tokens: ['worker', 'port:12345', 'now'] }];
    expect(collidesWithEvent('worker port:<*> now', tokenize, framed, 9)).toBe(true);
  });

  it('reports a collision when a framed placeholder covers a sibling placeholder', () => {
    const framed = [{ clusterId: 1, tokens: ['worker', 'port:<NUM>', 'now'] }];
    expect(collidesWithEvent('worker port:<*> now', tokenize, framed, 9)).toBe(true);
  });

  it('does not report a collision when framed placeholders keep different literal frames', () => {
    const framed = [{ clusterId: 1, tokens: ['worker', 'port:12345', 'now'] }];
    expect(collidesWithEvent('worker host:<*> now', tokenize, framed, 9)).toBe(false);
  });

  it('does not report a collision when a literal is narrower than the sibling placeholder', () => {
    const framed = [{ clusterId: 1, tokens: ['worker', 'port:<*>', 'now'] }];
    expect(collidesWithEvent('worker port:12345 now', tokenize, framed, 9)).toBe(false);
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

describe('selectAdoptionTargets — provenance', () => {
  // HPC asks two questions about two events that differ in one position: one writes
  // `****` there and one writes a number. Both answers were correct, and both were
  // adopted — but the second answer (`<*> <*> <*> <*> <*> <*>`) also *matched* the
  // first cluster, whose own answer had just kept `****` literal, and widening it
  // erased the distinction: 79 lines read as one event. The partition was a
  // similarity guess; the samples were not.
  const fans = [
    {
      clusterId: 18,
      members: ['Fan speeds ( 3552 3534 3375 **** 3515 3479 )'],
      currentTemplate: 'Fan speeds ( <NUM> <NUM> <NUM> **** <NUM> <NUM> )',
    },
    {
      clusterId: 19,
      members: ['Fan speeds ( 3552 3534 3375 4245 3515 3479 )'],
      currentTemplate: 'Fan speeds ( <NUM> <NUM> <NUM> <NUM> <NUM> <NUM> )',
    },
  ];

  it('never widens a literal of a cluster the answer was not asked about', () => {
    expect(
      selectAdoptionTargets('Fan speeds ( <*> <*> <*> <*> <*> <*> )', fans, undefined, [19]),
    ).toEqual([19]);
  });

  it('still widens the cluster the answer was asked about', () => {
    expect(
      selectAdoptionTargets('Fan speeds ( <*> <*> <*> <*> <*> <*> )', fans, undefined, [19]),
    ).toContain(19);
  });

  it('adopts an unsampled duplicate whose placeholders already cover the position', () => {
    // A sibling event spelled with a typed placeholder is the same event; refusing it
    // would cost grouping accuracy for nothing.
    const duplicates = [
      { clusterId: 1, members: ['disk read 10 bytes'], currentTemplate: 'disk read <NUM> bytes' },
      { clusterId: 2, members: ['disk read 20 bytes'], currentTemplate: 'disk read <*> bytes' },
    ];
    // Input order, like every other case here: the list is evidence-ordered, not a ranking.
    expect(selectAdoptionTargets('disk read <*> bytes', duplicates, undefined, [2])).toEqual([
      1, 2,
    ]);
  });

  it('refuses to open a framed symbolic token on a cluster the answer was not asked about', () => {
    // `****` has no word character: writing a wildcard inside its token erases a
    // symbolic literal just as a whole-token `<*>` would, so an unsampled cluster
    // must refuse it even when the placeholder is framed.
    const symbolic = [
      { clusterId: 1, members: ['fan **** status'], currentTemplate: 'fan **** status' },
    ];
    expect(selectAdoptionTargets('fan <*><*> status', symbolic, undefined, [9])).toEqual([]);
  });

  it('keeps the pre-provenance rule when no sample is named', () => {
    expect(selectAdoptionTargets('Fan speeds ( <*> <*> <*> <*> <*> <*> )', fans)).toEqual([18, 19]);
  });

  it('holds an unsampled cluster to the literal gate too', () => {
    // Thunderbird: the model answered `<*> <*> <*> <*>` for the four-token event
    // `sda1 sda2 sda3 sda4`, and the partition carried 4-token neighbours it was
    // never asked about. The symbolic-token rule saw words in `CMD`, `No`,
    // `topology` and let the answer erase them, collapsing every 4-token event
    // into one. The literal gate is the same licence for sampled and unsampled
    // clusters: digits and masked values may be widened, words may not.
    const members = [
      { clusterId: 1, members: ['sda1 sda2 sda3 sda4'], currentTemplate: 'sda1 sda2 sda3 sda4' },
      {
        clusterId: 2,
        members: ['(root) CMD (run-parts /etc/cron.hourly)'],
        currentTemplate: '(root) CMD (run-parts /etc/cron.hourly)',
      },
      {
        clusterId: 3,
        members: ['[ib_sm_sweep.c:1455]: No topology change'],
        currentTemplate: '[ib_sm_sweep.c:<NUM>]: No topology change',
      },
    ];
    const isValue = (literal: string): boolean => /\d/.test(literal);
    expect(selectAdoptionTargets('<*> <*> <*> <*>', members, undefined, [1], isValue)).toEqual([1]);
  });

  it('refuses a narrowing answer for a cluster it was not asked about', () => {
    // An unsampled cluster may only be adopted as a duplicate (or a licensed
    // widening); an answer that trades its wildcard for one sample's spelling is
    // narrowing on no evidence at all.
    const cluster = [
      {
        clusterId: 5,
        members: ['disk read 10 bytes from sdb'],
        currentTemplate: 'disk <*> bytes from <*>',
      },
    ];
    expect(
      selectAdoptionTargets('disk read 10 bytes from sdb', cluster, undefined, [9], () => true),
    ).toEqual([]);
  });
});

describe('complete-evidence narrowing', () => {
  const narrowable = [
    {
      clusterId: 4,
      members: ['Logging to http.requests.mapreduce is not defined'],
      currentTemplate: 'Logging to <HOSTNAME> is not defined',
      complete: true,
    },
  ];

  it('accepts a narrowing when the recorded members are the whole cluster', () => {
    // Every line the cluster holds was seen and every one of them carries the
    // literal; the template that names it describes all of them. A bounded sample
    // cannot prove that, which is why the evidence has to be complete.
    expect(
      selectAdoptionTargets(
        'Logging to http.requests.mapreduce is not defined',
        narrowable,
        undefined,
        [4],
      ),
    ).toEqual([4]);
  });

  it('refuses the same narrowing when the evidence is only a sample', () => {
    const sampled = [{ ...narrowable[0]!, complete: false }];
    expect(
      selectAdoptionTargets(
        'Logging to http.requests.mapreduce is not defined',
        sampled,
        undefined,
        [4],
      ),
    ).toEqual([]);
  });

  it('refuses narrowing an unsampled cluster even with complete evidence', () => {
    expect(
      selectAdoptionTargets(
        'Logging to http.requests.mapreduce is not defined',
        narrowable,
        undefined,
        [9],
      ),
    ).toEqual([]);
  });

  it('refuses to trade a literal for a placeholder on complete evidence', () => {
    // The literal gate is not waived by completeness: `null` is a word the model
    // may want to erase, and every member matching the widened template does not
    // make that word a value.
    const cluster = [
      {
        clusterId: 5,
        members: ['OutputCommitter set in config null'],
        currentTemplate: 'OutputCommitter set in config null',
        complete: true,
      },
    ];
    expect(
      selectAdoptionTargets(
        'OutputCommitter set in config <*>',
        cluster,
        undefined,
        [5],
        () => false,
      ),
    ).toEqual([]);
  });

  it('refuses a narrowing that changes the token count', () => {
    // Same tokens are the unit of comparison; a proposal that regroups the line is
    // not a narrowing of this template even when it matches every member.
    const cluster = [
      {
        clusterId: 8,
        members: ['Logging to http.requests.mapreduce is not defined'],
        currentTemplate: 'Logging <HOSTNAME> is not defined',
        complete: true,
      },
    ];
    expect(
      selectAdoptionTargets(
        'Logging to http.requests.mapreduce is not defined',
        cluster,
        undefined,
        [8],
      ),
    ).toEqual([]);
  });

  it('still requires every member to match the narrowed template', () => {
    const cluster = [
      {
        clusterId: 6,
        members: ['timeout of 10000ms exceeded', 'timeout of 20000ms exceeded'],
        currentTemplate: 'timeout of <NUM>ms exceeded',
        complete: true,
      },
    ];
    expect(selectAdoptionTargets('timeout of 10000ms exceeded', cluster, undefined, [6])).toEqual(
      [],
    );
  });
});

describe('hasPlaceholder', () => {
  it('finds whole and framed placeholders but not literal angle runs', () => {
    expect(hasPlaceholder('<*>')).toBe(true);
    expect(hasPlaceholder('port:<NUM>')).toBe(true);
    expect(hasPlaceholder('alpha')).toBe(false);
    expect(hasPlaceholder('<init>')).toBe(false);
    expect(hasPlaceholder('a <foo <*>')).toBe(true);
    expect(hasPlaceholder('a <foo')).toBe(false);
    expect(hasPlaceholder('')).toBe(false);
  });
});
