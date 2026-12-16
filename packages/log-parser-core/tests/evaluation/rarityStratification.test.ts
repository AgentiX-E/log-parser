/**
 * Rare-group stratification of template metrics.
 *
 * Loghub-2.0 is long-tailed: a handful of templates own almost every line while a long
 * tail owns a few. The macro average is dominated by the head, so a parser can read
 * well overall and still be wrong on every rare event — the ones that are often the
 * operationally interesting ones. TRAIL/TAILOR (arXiv 2609.25261) defines a rare group
 * as an oracle template with fewer than five instances; this module applies that cut
 * to the TA-Eval-Rep metrics the project already computes, without changing them.
 */
import { describe, expect, it } from 'vitest';
import {
  computeStratifiedMetrics,
  isRareGroup,
  partitionByRarity,
  RARE_GROUP_THRESHOLD,
} from '../../src/evaluation/rarityStratification.js';

describe('isRareGroup', () => {
  it('uses the TAILOR cut: fewer than five instances', () => {
    expect(isRareGroup(1)).toBe(true);
    expect(isRareGroup(2)).toBe(true);
    expect(isRareGroup(4)).toBe(true);
    expect(isRareGroup(5)).toBe(false);
    expect(isRareGroup(6)).toBe(false);
    expect(RARE_GROUP_THRESHOLD).toBe(5);
  });

  it('rejects non-positive sizes instead of silently calling them rare', () => {
    expect(() => isRareGroup(0)).toThrow();
    expect(() => isRareGroup(-1)).toThrow();
  });
});

describe('partitionByRarity', () => {
  it('groups line indices by the size of their oracle template', () => {
    // sizes: A=2 (rare), B=4 (rare), C=5 (frequent, at the boundary)
    const truth = ['A', 'A', 'B', 'B', 'B', 'B', 'C', 'C', 'C', 'C', 'C'];
    const { rare, frequent } = partitionByRarity(truth);
    expect(rare).toEqual([0, 1, 2, 3, 4, 5]);
    expect(frequent).toEqual([6, 7, 8, 9, 10]);
  });

  it('treats the boundary size of exactly five as frequent', () => {
    const truth = ['X', 'X', 'X', 'X', 'X'];
    expect(partitionByRarity(truth).rare).toEqual([]);
    expect(partitionByRarity(truth).frequent).toEqual([0, 1, 2, 3, 4]);
  });

  it('accepts a custom threshold', () => {
    const truth = ['A', 'A', 'A', 'B'];
    const { rare, frequent } = partitionByRarity(truth, 3);
    expect(rare).toEqual([3]); // B has 1 < 3
    expect(frequent).toEqual([0, 1, 2]); // A has 3, not < 3
  });

  it('returns empty partitions for no lines', () => {
    expect(partitionByRarity([])).toEqual({ rare: [], frequent: [] });
  });
});

describe('computeStratifiedMetrics', () => {
  it('rare and frequent line counts add up to overall', () => {
    const truth = ['A', 'A', 'B', 'B', 'B', 'B', 'C', 'C', 'C', 'C', 'C'];
    const parsed = ['A', 'A', 'B', 'B', 'WRONG', 'B', 'C', 'C', 'C', 'C', 'C'];
    const r = computeStratifiedMetrics(truth, parsed);
    expect(r.rare.totalLines + r.frequent.totalLines).toBe(r.overall.totalLines);
    expect(r.overall.totalLines).toBe(11);
    expect(r.rare.totalLines).toBe(6);
    expect(r.frequent.totalLines).toBe(5);
  });

  it('exposes a rare-event blind spot the overall number hides', () => {
    // Two rare groups of 2 lines, parsed wrong; one frequent group of 10, parsed right.
    const truth = ['r1', 'r1', 'r2', 'r2', ...Array(10).fill('F')];
    const parsed = ['bad', 'bad', 'bad', 'bad', ...Array(10).fill('F')];
    const r = computeStratifiedMetrics(truth, parsed);
    expect(r.rare.pa).toBe(0);
    expect(r.rare.fta).toBe(0);
    expect(r.frequent.pa).toBe(1);
    // Overall PA is dominated by the 10 frequent lines.
    expect(r.overall.pa).toBeCloseTo(10 / 14, 6);
  });

  it('the overall block equals computeTemplateMetrics on the full input', () => {
    const truth = ['A', 'B', 'B', 'C', 'C', 'C'];
    const parsed = ['A', 'X', 'B', 'C', 'C', 'Y'];
    const r = computeStratifiedMetrics(truth, parsed);
    // Only oracle group A (1 line, parsed 'A') is reproduced exactly; B and C
    // are each split, so GA = 1/6. This is computeTemplateMetrics' own semantics.
    expect(r.overall.ga).toBeCloseTo(1 / 6, 6);
    expect(r.overall.totalLines).toBe(6);
  });

  it('throws when truth and parsed are not aligned', () => {
    expect(() => computeStratifiedMetrics(['A', 'B'], ['A'])).toThrow();
  });

  it('all-singleton input puts every line in the rare partition', () => {
    const truth = ['a', 'b', 'c'];
    const parsed = ['a', 'b', 'c'];
    const r = computeStratifiedMetrics(truth, parsed);
    expect(r.rare.totalLines).toBe(3);
    expect(r.frequent.totalLines).toBe(0);
    expect(r.rare.pa).toBe(1);
    // No frequent groups means no frequent template metrics, not a divide-by-zero.
    expect(Number.isFinite(r.frequent.fta)).toBe(true);
  });
});
