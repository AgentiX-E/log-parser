/**
 * Information-aware sampling.
 *
 * The claim under test is narrow and falsifiable: given a partition where some
 * lines carry rare detail and others are near-duplicates, the sampler must show
 * the LLM the rare detail. The previous fallback (`slice(0, 5)`) provably did not.
 */
import { describe, it, expect } from 'vitest';
import { EntropyDppSampler, informationScores } from '../../src/control/EntropyDppSampler.js';

const PARTITION = [
  'user alice login ok',
  'user bob login ok',
  'user carol login ok',
  'user dave login ok',
  'user erin login ok',
  'user frank login ok',
  'user alice login failed reason=expired_certificate',
  'user bob login failed reason=account_locked',
];

describe('informationScores', () => {
  it('scores rare-token lines higher than boilerplate lines', () => {
    const scores = informationScores(PARTITION);
    const boilerplate = scores[0]!;
    const rare = scores[6]!;
    expect(rare).toBeGreaterThan(boilerplate);
  });

  it('handles empty input', () => {
    expect(informationScores([])).toEqual([]);
  });

  it('returns zero for blank lines', () => {
    expect(informationScores(['', '  '])).toEqual([0, 0]);
  });

  it('is bounded in [0, 1]', () => {
    for (const score of informationScores(PARTITION)) {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  });
});

describe('EntropyDppSampler', () => {
  const sampler = new EntropyDppSampler();

  it('returns every index when the partition is smaller than k', () => {
    const picks = sampler.select(PARTITION.slice(0, 2), 5);
    expect(picks.map((p) => p.index)).toEqual([0, 1]);
  });

  it('returns nothing for an empty partition or k <= 0', () => {
    expect(sampler.select([], 3)).toEqual([]);
    expect(sampler.select(PARTITION, 0)).toEqual([]);
  });

  it('selects exactly k distinct indices', () => {
    const picks = sampler.select(PARTITION, 4);
    expect(picks.length).toBe(4);
    expect(new Set(picks.map((p) => p.index)).size).toBe(4);
  });

  it('prefers informative lines over boilerplate', () => {
    // k=2 from a partition where only two lines carry rare detail.
    const picks = sampler.select(PARTITION, 2);
    const indices = picks.map((p) => p.index);
    expect(indices.some((index) => index >= 6)).toBe(true);
  });

  it('works without an embedding provider by fitting TF-IDF internally', () => {
    const picks = sampler.select(PARTITION, 3);
    expect(picks.length).toBe(3);
    for (const pick of picks) {
      expect(pick.score).toBeGreaterThanOrEqual(0);
    }
  });

  it('accepts externally supplied vectors', () => {
    const vectors = PARTITION.map((_, index) => {
      const vector = [0, 0, 0];
      vector[index % 3] = index >= 6 ? 0.9 : 0.1;
      return vector;
    });
    const picks = sampler.select(PARTITION, 3, vectors);
    expect(picks.length).toBe(3);
  });

  it('supports the plain dpp strategy', () => {
    const picks = sampler.select(PARTITION, 3, undefined, 'dpp');
    expect(picks.length).toBe(3);
    expect(new Set(picks.map((p) => p.index)).size).toBe(3);
  });

  it('supports the centroid-similarity strategy', () => {
    const picks = sampler.select(PARTITION, 2, undefined, 'similar');
    expect(picks.length).toBe(2);
    // The two most central lines are plain successes, not the rare failures.
    expect(picks.every((p) => p.index < 6)).toBe(true);
  });

  it('is deterministic for the random strategy', () => {
    const first = sampler.select(PARTITION, 3, undefined, 'random');
    const second = sampler.select(PARTITION, 3, undefined, 'random');
    expect(first.map((p) => p.index)).toEqual(second.map((p) => p.index));
  });

  it('handles partitions of identical lines', () => {
    const identical = Array.from({ length: 10 }, () => 'same line every time');
    const picks = sampler.select(identical, 3);
    expect(picks.length).toBe(3);
    expect(new Set(picks.map((p) => p.index)).size).toBe(3);
  });

  it('handles empty vectors without dividing by zero', () => {
    const picks = sampler.select(
      PARTITION,
      2,
      PARTITION.map(() => []),
    );
    expect(picks.length).toBe(2);
    expect(Number.isNaN(picks[0]!.score)).toBe(false);
  });

  it('handles vectors of different dimensionality', () => {
    const ragged = PARTITION.map((_, index) => (index % 2 === 0 ? [1, 0] : [1, 0, 0]));
    const picks = sampler.select(PARTITION, 2, ragged);
    expect(picks.length).toBe(2);
  });
});

describe('EntropyDppSampler — degenerate vector input', () => {
  it('survives an empty vector list in similarity mode', () => {
    const sampler = new EntropyDppSampler();
    const picks = sampler.select(['a b', 'c d', 'e f'], 2, [], 'similar');
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.every((pick) => pick.index >= 0 && pick.index < 3)).toBe(true);
  });

  it('survives ragged vectors from a heterogeneous provider', () => {
    const sampler = new EntropyDppSampler();
    const picks = sampler.select(['a b', 'c d', 'e f'], 2, [[1, 0], [0], [1, 1, 1]], 'similar');
    expect(picks).toHaveLength(2);
    expect(new Set(picks.map((pick) => pick.index)).size).toBe(2);
  });

  it('still samples with ragged vectors in dpp mode', () => {
    const sampler = new EntropyDppSampler();
    const picks = sampler.select(['a b', 'c d', 'e f'], 2, [[1, 0], [0, 1], [1]], 'dpp');
    expect(picks.length).toBeGreaterThan(0);
  });
});

describe('EntropyDppSampler — ragged vectors in the default strategy', () => {
  it('compares vectors of different lengths without throwing', () => {
    const sampler = new EntropyDppSampler();
    const picks = sampler.select(['a b', 'c d', 'e f'], 2, [[1, 0, 0], [1], [0, 1]], 'entropy-dpp');
    expect(picks).toHaveLength(2);
    expect(new Set(picks.map((pick) => pick.index)).size).toBe(2);
  });
});
