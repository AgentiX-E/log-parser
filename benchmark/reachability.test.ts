import { describe, expect, it } from 'vitest';

import { annotationConflicts, oracleLabelMap } from './reachability.js';

describe('oracleLabelMap', () => {
  it('collects the oracle token each raw token was aligned to', () => {
    const lines = [
      'store=KSKeyedStore path="/a/b" locked=NO',
      'store=KSKeyedStore path="/c/d" locked=NO',
    ];
    const oracle = [
      'store=KSKeyedStore path="<*>" locked=NO',
      'store=KSKeyedStore path=<*> locked=NO',
    ];
    const labels = oracleLabelMap(lines, oracle);
    expect([...(labels.get('path="/a/b"') ?? [])]).toEqual(['path="<*>"']);
    expect([...(labels.get('path="/c/d"') ?? [])]).toEqual(['path=<*>']);
    expect([...(labels.get('locked=NO') ?? [])]).toEqual(['locked=NO']);
  });

  it('records both labels when the same raw token is annotated two ways', () => {
    const lines = ['path="/servers"', 'path="/servers"'];
    const oracle = ['path="<*>"', 'path=<*>'];
    const labels = oracleLabelMap(lines, oracle);
    expect([...(labels.get('path="/servers"') ?? [])].sort()).toEqual(['path="<*>"', 'path=<*>']);
  });

  it('throws when the sequences are not aligned', () => {
    expect(() => oracleLabelMap(['one'], [])).toThrow(/misaligned corpus/);
  });
});

describe('annotationConflicts', () => {
  // The Mac quoted-path conflict: three lines carry the same raw token but the
  // oracle labels it quoted on two lines and bare on the other.
  const lines = [
    'store=KS path="/servers" errors=0',
    'store=KS path="/servers" errors=0',
    'store=KS path="/servers" errors=0',
  ];
  const oracle = [
    'store=KS path="<*>" errors=<*>',
    'store=KS path="<*>" errors=<*>',
    'store=KS path=<*> errors=<*>',
  ];
  const labels = oracleLabelMap(lines, oracle);

  it('returns the conflicting position when the token has two oracle labels', () => {
    const conflicts = annotationConflicts(
      lines[2]!,
      oracle[2]!,
      'store=KS path="<*>" errors=<*>',
      labels,
    );
    expect(conflicts).toEqual([
      { position: 1, raw: 'path="/servers"', labels: ['path="<*>"', 'path=<*>'] },
    ]);
  });

  it('is empty when the oracle label is unanimous and the engine simply missed it', () => {
    const unanimous = oracleLabelMap(['x=1 y=2', 'x=3 y=2'], ['x=<*> y=2', 'x=<*> y=2']);
    expect(annotationConflicts('x=9 y=2', 'x=<*> y=2', 'x=9 y=2', unanimous)).toEqual([]);
  });

  it('is empty when the line is not alignable token-for-token', () => {
    expect(annotationConflicts('a b c', 'a <*> <*>', 'a <*>', labels)).toEqual([]);
  });
});

describe('Mac quoted-path conflict', () => {
  // The three lines that carry the `path="/…/Servers">` token, by the quoted/bare
  // label of their three `path=` fields as the oracle annotates them.
  const annotates = [
    ['Q', 'Q', 'B'],
    ['Q', 'Q', 'Q'],
    ['B', 'B', 'B'],
  ];

  it('no per-position quote policy matches more than one of the three lines', () => {
    let best = 0;
    for (let mask = 0; mask < 8; mask += 1) {
      const policy = [0, 1, 2].map((bit) => ((mask >> bit) & 1 ? 'Q' : 'B'));
      const matches = annotates.filter((labels) => labels.every((l, i) => l === policy[i])).length;
      best = Math.max(best, matches);
    }
    expect(best).toBe(1);
  });
});
