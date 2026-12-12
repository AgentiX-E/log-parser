/**
 * The error taxonomy is a claim about *why* PA is lost, and a claim that is not
 * tested is a guess with a table around it. These cases pin the classification
 * rules and, more importantly, the contract that the diagnosis never disagrees
 * with `computeTemplateMetrics` about the score.
 */
import { describe, it, expect } from 'vitest';
import {
  DIVERGENCE_KINDS,
  classifyDivergence,
  diagnoseCorpus,
  dominantKind,
  emptyKindCounts,
  renderDiagnosisMarkdown,
  sumKinds,
  tokenizeForDiff,
  type DiagnosisReport,
} from '../../src/benchmark/paDiagnosis.js';
import { computeTemplateMetrics } from '../../src/evaluation/templateMetrics.js';

describe('tokenizeForDiff', () => {
  it('splits on runs of whitespace and drops empties', () => {
    expect(tokenizeForDiff('  a \t b   c ')).toStrictEqual(['a', 'b', 'c']);
  });

  it('returns nothing for an empty template', () => {
    expect(tokenizeForDiff('   ')).toStrictEqual([]);
  });
});

describe('classifyDivergence', () => {
  it('reports shape when the token counts differ, whatever the cause', () => {
    // OpenStack: the request line is one token in the oracle and four in ours.
    expect(
      classifyDivergence(
        '<*> <*> <*> HTTP/<*>.<*>" status: <*> len: <*>',
        '<*> "GET <*>" status: <*> len: <*>',
      ),
    ).toStrictEqual({ kind: 'shape', at: 0 });
  });

  it('does not call two adjacent placeholders a shape change', () => {
    // `<*><*>` is one token: the count matches, so the honest label is the mask
    // that swallowed the separator, not a tokenisation split.
    expect(classifyDivergence('file <*><*>', 'file <*>')).toStrictEqual({
      kind: 'under-mask',
      at: 1,
    });
  });

  it('reports over-mask when a literal became a placeholder', () => {
    expect(
      classifyDivergence('<*> <*> HTTP/<*>.<*>" status: <*>', '<*> "GET <*>" status: <*>'),
    ).toStrictEqual({ kind: 'over-mask', at: 1 });
  });

  it('reports under-mask when a placeholder stayed a literal', () => {
    expect(
      classifyDivergence('session closed for user root', 'session closed for user <*>'),
    ).toStrictEqual({ kind: 'under-mask', at: 4 });
  });

  it('reports literal when both sides are literal but differ', () => {
    expect(
      classifyDivergence(
        'Address change detected. Old: msra-sa-<*>/<*> New: <*>',
        'Address change detected. Old: <*>/<*> New: <*>',
      ),
    ).toStrictEqual({ kind: 'literal', at: 4 });
  });

  it('labels a line that is wrong in both directions by the first divergence', () => {
    // Position 1 masks what the oracle keeps, position 3 keeps what the oracle
    // masks. The earlier position is the one a reader would fix first.
    expect(classifyDivergence('a <*> c d', 'a b c <*>')).toStrictEqual({
      kind: 'over-mask',
      at: 1,
    });
    expect(classifyDivergence('a b c <*>', 'a <*> c d')).toStrictEqual({
      kind: 'under-mask',
      at: 1,
    });
  });

  it('reports position 0 when only whitespace differs', () => {
    // Unreachable through the pipeline (abstract templates are whitespace-
    // normalised), but the classifier is total: two strings that differ yet
    // tokenise identically must not produce a negative position.
    expect(classifyDivergence('a  b', 'a b')).toStrictEqual({ kind: 'literal', at: 0 });
  });

  it('never returns shape for equal-length templates', () => {
    expect(classifyDivergence('a b', 'a c').kind).toBe('literal');
    expect(classifyDivergence('<*> b', 'a b').kind).toBe('over-mask');
  });
});

describe('diagnoseCorpus', () => {
  const oracle = [
    'Received block <*> of size <*> from <*>',
    'Received block <*> of size <*> from <*>',
    'Deleting block <*> file <*>',
    'session closed for user <*>',
    'synchronized to <*>, stratum <*>',
  ];
  const parsed = [
    'Received block <*> of size <*> from <*>', // right
    'Received block <*> of size <*> from /<*>', // under-mask: the `/` survived
    'Deleting block <*> file <*><*>', // under-mask: two placeholders, no separator
    'session closed for user root', // under-mask
    '<*> synchronized to <*>, stratum <*>', // shape: an extra leading token
  ];

  it('agrees with the harness on PA and counts the wrong lines itself', () => {
    const diagnosis = diagnoseCorpus('fixture', oracle, parsed);
    expect(diagnosis.pa).toBe(computeTemplateMetrics(oracle, parsed).pa);
    expect(diagnosis.lines).toBe(5);
    expect(diagnosis.wrongLines).toBe(4);
  });

  it('buckets every wrong line into exactly one kind', () => {
    const diagnosis = diagnoseCorpus('fixture', oracle, parsed);
    const sum = DIVERGENCE_KINDS.reduce((total, kind) => total + diagnosis.kinds[kind], 0);
    expect(sum).toBe(diagnosis.wrongLines);
    expect(diagnosis.kinds.shape).toBe(1);
    expect(diagnosis.kinds['under-mask']).toBe(3);
  });

  it('aggregates repeated pairs and sorts them by frequency', () => {
    // Three identical misses are one row with `lines: 3`, not three rows.
    const repeated = ['a b c', 'a b c', 'a b c', 'x y z'];
    const produced = ['a <*> c', 'a <*> c', 'a <*> c', 'x <*> z'];
    const diagnosis = diagnoseCorpus('repeated', repeated, produced);
    expect(diagnosis.top).toHaveLength(2);
    expect(diagnosis.top[0]).toMatchObject({ parsed: 'a <*> c', lines: 3, kind: 'over-mask' });
    expect(diagnosis.top[1]).toMatchObject({ lines: 1 });
  });

  it('keeps only the requested number of pairs', () => {
    expect(diagnoseCorpus('fixture', oracle, parsed, 1).top).toHaveLength(1);
  });

  it('reports nothing to explain when every line is right', () => {
    const diagnosis = diagnoseCorpus('perfect', oracle, oracle);
    expect(diagnosis).toMatchObject({ pa: 1, wrongLines: 0, top: [] });
  });
});

describe('aggregation', () => {
  const corpus = diagnoseCorpus('fixture', ['a b', 'a <*>'], ['a <*>', 'a <*>']);

  it('sums kinds across corpora', () => {
    expect(sumKinds([corpus, corpus])).toStrictEqual({ ...emptyKindCounts(), 'over-mask': 2 });
  });

  it('names the dominant kind and its share', () => {
    expect(dominantKind(sumKinds([corpus]))).toStrictEqual({ kind: 'over-mask', share: 1 });
  });

  it('does not divide by zero when nothing is wrong', () => {
    expect(dominantKind(emptyKindCounts()).share).toBe(0);
  });
});

describe('renderDiagnosisMarkdown', () => {
  const report: DiagnosisReport = {
    system: 'engine',
    corpora: [diagnoseCorpus('fixture', ['a b'], ['a <*>'])],
    kinds: sumKinds([diagnoseCorpus('fixture', ['a b'], ['a <*>'])]),
  };

  it('states the score, the counts and the dominant cause', () => {
    const markdown = renderDiagnosisMarkdown(report);
    expect(markdown).toContain('| fixture | 1 | 0.0% | 1 |');
    expect(markdown).toContain('The dominant cause is **over-mask** (100.0% of 1 wrong lines).');
  });

  it('omits the per-corpus section when there is nothing to show', () => {
    const clean: DiagnosisReport = {
      system: 'engine',
      corpora: [diagnoseCorpus('clean', ['a'], ['a'])],
      kinds: emptyKindCounts(),
    };
    expect(renderDiagnosisMarkdown(clean)).not.toContain('worst');
  });

  it('describes each kind with the change it implies', () => {
    for (const kind of DIVERGENCE_KINDS) {
      const kinds = { ...emptyKindCounts(), [kind]: 1 };
      const markdown = renderDiagnosisMarkdown({ system: 's', corpora: [], kinds });
      expect(markdown).toContain(`The dominant cause is **${kind}**`);
    }
  });
});
