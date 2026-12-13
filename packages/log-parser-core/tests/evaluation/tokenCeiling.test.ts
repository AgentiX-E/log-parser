/**
 * The ceiling is a claim about the annotation and about a parser class, so the
 * cases are the shapes the published corpora actually contain: a timestamp whose
 * annotation drops tokens, a list the annotation collapses, a word it rewrites.
 */
import { describe, expect, it } from 'vitest';
import {
  boundOfLine,
  buildCeilingReport,
  computeTokenCeiling,
  renderCeilingMarkdown,
  tokensOf,
  type CeilingReportEntry,
} from '../../src/evaluation/tokenCeiling.js';

describe('tokensOf', () => {
  it('splits on any run of whitespace', () => {
    expect(tokensOf('  a\tb   c ')).toEqual(['a', 'b', 'c']);
  });

  it('returns nothing for a message with no tokens', () => {
    expect(tokensOf('')).toEqual([]);
    expect(tokensOf('   \t ')).toEqual([]);
  });
});

describe('boundOfLine', () => {
  it('admits a line the template could have been cut from', () => {
    expect(
      boundOfLine(
        'session opened for user cyrus by (uid=0)',
        'session opened for user <*> by (uid=<*>)',
      ),
    ).toBeNull();
  });

  it('admits a placeholder that stands inside a token', () => {
    expect(
      boundOfLine(
        "Loading offline registry hive: x, into registry key 'HKLM\\SOFTWARE' from path 'C:\\x'",
        "Loading offline registry hive: <*>, into registry key '<*>' from path '<*>'",
      ),
    ).toBeNull();
  });

  it('refuses a rewritten word at the same token count', () => {
    expect(boundOfLine('a connection was canceled', 'a connection was aborted')).toBe('literal');
  });

  it('refuses an annotation that adds or drops a whole token', () => {
    expect(boundOfLine('a b', 'a b c')).toBe('shape');
    expect(boundOfLine('a b c', 'a b')).toBe('shape');
  });

  it('refuses a wildcard that would have to match nothing', () => {
    expect(boundOfLine('uid=', 'uid=<*>')).toBe('literal');
  });

  it('keeps a literal token from absorbing its neighbour', () => {
    // Only a wildcard may span tokens, and in token mode a wildcard is one token:
    // `from` cannot swallow `anywhere`, and `<*>` cannot swallow two words.
    expect(boundOfLine('connection from anywhere now', 'connection from <*>', 'token')).toBe(
      'shape',
    );
    expect(boundOfLine('connection from anywhere now', 'connection from <*>', 'run')).toBeNull();
  });

  it('separates a one-token wildcard from a collapsing one', () => {
    // Linux: the annotation writes `at <*>:<*>:<*>` for `at Fri Jun 17 07:07:00 2005`.
    // Only a wildcard that may collapse a run can get there, and it can: the two
    // colons of the clock are inside the span.
    const line =
      'connection from 24.54.76.216 (24-54-76-216.bflony.adelphia.net) at Fri Jun 17 07:07:00 2005';
    const oracle = 'connection from <*> (<*>) at <*>:<*>:<*>';
    expect(boundOfLine(line, oracle, 'token')).toBe('shape');
    expect(boundOfLine(line, oracle, 'run')).toBeNull();
  });

  it('collapses a list of blocks only in run mode', () => {
    const line = 'BLOCK* ask 10.0.0.1:5000 to delete blk_1 blk_2 blk_3';
    const oracle = 'BLOCK* ask <*>:<*> to delete <*>';
    expect(boundOfLine(line, oracle, 'token')).toBe('shape');
    expect(boundOfLine(line, oracle, 'run')).toBeNull();
  });

  it('revisits a state instead of exploring it twice', () => {
    // Two collapsing wildcards reach the same (token, template) pair by different
    // cuts; the memo has to answer the second one without walking the tail again.
    expect(boundOfLine('a b c d', '<*> <*> zzz', 'run')).toBe('shape');
  });

  it('treats regex metacharacters in a literal as text', () => {
    expect(boundOfLine('a (b) [c] d.e', 'a (b) [c] d.e')).toBeNull();
    expect(boundOfLine('a (b) [c] dXe', 'a (b) [c] d.e')).toBe('literal');
  });
});

describe('computeTokenCeiling', () => {
  it('reports zeroes for an empty corpus', () => {
    expect(computeTokenCeiling([], [])).toEqual({
      lines: 0,
      feasibleLines: 0,
      shapeBoundLines: 0,
      literalBoundLines: 0,
      lineCeiling: 0,
      templates: 0,
      feasibleTemplates: 0,
      templateCeiling: 0,
    });
  });

  it('counts reasons and fractions', () => {
    const oracle = ['a <*>', 'a <*>', 'b <*> c <*>', 'x y'];
    const lines = ['a 1', 'a 2', 'b 1 c 2', 'x z'];
    expect(computeTokenCeiling(oracle, lines)).toEqual({
      lines: 4,
      feasibleLines: 3,
      shapeBoundLines: 0,
      literalBoundLines: 1,
      lineCeiling: 0.75,
      templates: 3,
      feasibleTemplates: 2,
      templateCeiling: 2 / 3,
    });
  });

  it('counts a template once even when it covers many lines', () => {
    const ceiling = computeTokenCeiling(['a <*>', 'a <*>', 'a <*>'], ['a 1', 'a 2', 'a 3']);
    expect(ceiling.templates).toBe(1);
    expect(ceiling.feasibleTemplates).toBe(1);
    expect(ceiling.templateCeiling).toBe(1);
  });

  it('refuses a template when one of its lines is infeasible', () => {
    const ceiling = computeTokenCeiling(['a <*>', 'a <*>'], ['a 1', 'a 1 2']);
    expect(ceiling.feasibleLines).toBe(1);
    expect(ceiling.shapeBoundLines).toBe(1);
    expect(ceiling.feasibleTemplates).toBe(0);
    expect(ceiling.templateCeiling).toBe(0);
  });

  it('raises the ceiling when a wildcard may collapse a run', () => {
    const oracle = ['to delete <*>', 'to delete <*>'];
    const lines = ['to delete blk_1', 'to delete blk_1 blk_2'];
    expect(computeTokenCeiling(oracle, lines).lineCeiling).toBe(0.5);
    expect(computeTokenCeiling(oracle, lines, 'run').lineCeiling).toBe(1);
  });

  it('throws when the sequences are not aligned', () => {
    expect(() => computeTokenCeiling(['a'], ['a', 'b'])).toThrow(/must be aligned/);
  });
});

describe('buildCeilingReport', () => {
  const entry = (
    dataset: string,
    pa: number,
    fta: number,
    feasible: number,
  ): CeilingReportEntry => {
    const oracle = Array.from({ length: 4 }, () => 'a <*>');
    const lines = Array.from({ length: 4 }, (_, index) => (index < feasible ? 'a 1' : 'a 1 2'));
    return {
      dataset,
      pa,
      fta,
      token: computeTokenCeiling(oracle, lines),
      run: computeTokenCeiling(oracle, lines, 'run'),
    };
  };

  it('averages the corpora rather than the lines', () => {
    const report = buildCeilingReport('engine', [entry('one', 0.5, 0.4, 4), entry('two', 1, 1, 2)]);
    expect(report.macro.tokenCeiling).toBeCloseTo(0.75, 10);
    expect(report.macro.pa).toBeCloseTo(0.75, 10);
    // The second corpus's only template is denied by one of its own lines in token
    // mode, so its group ceiling is 0 and the macro mean is (1 + 0) / 2.
    expect(report.macro.templateCeiling).toBeCloseTo(0.5, 10);
    expect(report.macro.fta).toBeCloseTo(0.7, 10);
    // A collapsing wildcard absorbs `a 1 2`, so that ceiling does not drop.
    expect(report.macro.runCeiling).toBeCloseTo(1, 10);
  });

  it('reports zero for an empty report instead of NaN', () => {
    const report = buildCeilingReport('engine', []);
    expect(report.macro).toEqual({
      tokenCeiling: 0,
      runCeiling: 0,
      templateCeiling: 0,
      pa: 0,
      fta: 0,
    });
    expect(renderCeilingMarkdown(report)).toContain('**0.0%**');
  });

  it('renders both ceilings and the headroom between them', () => {
    const report = buildCeilingReport('engine', [entry('one', 0.5, 0.4, 3)]);
    const markdown = renderCeilingMarkdown(report);
    expect(markdown).toContain('## Line-preserving ceiling — engine');
    expect(markdown).toContain('| one | 4 | 1 | 50.0% | 75.0% | 100.0% | 50.0pp | 40.0% | 0.0% |');
    expect(markdown).toContain('below the ceiling its own class allows');
  });
});
