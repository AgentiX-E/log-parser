import { describe, expect, it } from 'vitest';
import { alignTokens } from '../../src/templating/Alignment.js';

describe('alignTokens', () => {
  it('reports no gap for identical sequences', () => {
    const result = alignTokens(['a', 'b', 'c'], ['a', 'b', 'c']);
    expect(result.gaps).toEqual([]);
    expect(result.matched).toBe(3);
  });

  it('collapses an insertion into one region', () => {
    const result = alignTokens(['a', 'b'], ['a', 'x', 'y', 'b']);
    expect(result.gaps).toEqual([{ leftStart: 1, leftEnd: 1, rightStart: 1, rightEnd: 3 }]);
    expect(result.matched).toBe(2);
  });

  it('collapses a deletion into one region', () => {
    const result = alignTokens(['a', 'x', 'y', 'b'], ['a', 'b']);
    expect(result.gaps).toEqual([{ leftStart: 1, leftEnd: 3, rightStart: 1, rightEnd: 1 }]);
    expect(result.matched).toBe(2);
  });

  it('reads a substitution as one region rather than two', () => {
    const result = alignTokens(['a', 'x', 'c'], ['a', 'y', 'c']);
    expect(result.gaps).toEqual([{ leftStart: 1, leftEnd: 2, rightStart: 1, rightEnd: 2 }]);
    expect(result.matched).toBe(2);
  });

  it('keeps repeated placeholders from inventing a second region', () => {
    // The HPC fan-speed template: the only real disagreement is the sensor reading, and
    // a plain LCS can pair the six `<*>` in ways that split it into two regions.
    const left = ['(', '<*>', '<*>', '<*>', '****', '<*>', '<*>', ')'];
    const right = ['(', '<*>', '<*>', '<*>', '<*>', '<*>', '<*>', ')'];
    const result = alignTokens(left, right);
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toEqual({ leftStart: 4, leftEnd: 5, rightStart: 4, rightEnd: 5 });
    expect(result.matched).toBe(7);
  });

  it('reports two regions when the differences are far apart', () => {
    const result = alignTokens(['a', 'x', 'm', 'n', 'y', 'z'], ['a', 'p', 'm', 'n', 'q', 'z']);
    expect(result.gaps).toHaveLength(2);
    expect(result.matched).toBe(4);
  });

  it('handles an empty side', () => {
    expect(alignTokens([], ['a', 'b'])).toEqual({
      gaps: [{ leftStart: 0, leftEnd: 0, rightStart: 0, rightEnd: 2 }],
      matched: 0,
    });
    expect(alignTokens(['a'], [])).toEqual({
      gaps: [{ leftStart: 0, leftEnd: 1, rightStart: 0, rightEnd: 0 }],
      matched: 0,
    });
  });

  it('handles two empty sequences', () => {
    expect(alignTokens([], [])).toEqual({ gaps: [], matched: 0 });
  });

  it('reports a single region when nothing matches', () => {
    const result = alignTokens(['a', 'b'], ['c', 'd']);
    expect(result.gaps).toEqual([{ leftStart: 0, leftEnd: 2, rightStart: 0, rightEnd: 2 }]);
    expect(result.matched).toBe(0);
  });

  it('prefers the alignment with more matches even when it needs more regions', () => {
    // Matching `b` twice is worth one extra region; matching nothing is not.
    const result = alignTokens(['a', 'b', 'c'], ['b', 'a', 'b', 'c']);
    expect(result.matched).toBe(3);
    expect(result.gaps).toHaveLength(1);
  });

  it('is deterministic across runs', () => {
    const left = ['<*>', 'x', '<*>', 'x', '<*>'];
    const right = ['<*>', 'y', '<*>', 'y', '<*>'];
    const first = alignTokens(left, right);
    const second = alignTokens(left, right);
    expect(second).toEqual(first);
  });
});
