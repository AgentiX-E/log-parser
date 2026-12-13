import { describe, expect, it } from 'vitest';

import {
  compareClaims,
  deltaClaim,
  headlineClaims,
  perCorpusClaims,
  referenceRowClaims,
  sectionOf,
  tableRowClaims,
} from './verify-numbers.js';

/**
 * A stand-in system row. The readers only need `macro` and `datasets`, so the
 * fixture carries those and nothing else — a fixture that mirrors the whole
 * artefact would be a second definition of it.
 */
function system(ga: number, pa: number, fta: number, datasets: readonly [string, number][] = []) {
  return {
    macro: { ga, pa, fta },
    datasets: datasets.map(([dataset, corpusFta]) => ({
      dataset,
      metrics: { fta: corpusFta },
    })),
  };
}

const ENGINE = system(0.963625, 0.89903125, 0.8128888, [
  ['HDFS', 1],
  ['Hadoop', 0.769],
  ['Apache', 1],
]);
const BASELINE = system(0.563, 0.412, 0.429, [
  ['HDFS', 0],
  ['Hadoop', 0.351],
  ['Apache', 0],
]);

describe('headline', () => {
  it('reads the three figures out of the sentence every round writes first', () => {
    const claims = headlineClaims(
      '16 datasets, macro GA 96.4% / PA 89.9% / FTA 81.3% at zero tokens',
      'r',
      ENGINE,
    );
    expect(claims.map((claim) => (claim.claim * 100).toFixed(1))).toEqual(['96.4', '89.9', '81.3']);
    expect(claims.map((claim) => claim.where)).toEqual([
      'r: headline GA',
      'r: headline PA',
      'r: headline FTA',
    ]);
  });

  it('returns nothing when the sentence is absent, rather than inventing a claim', () => {
    expect(headlineClaims('no numbers here', 'r', ENGINE)).toEqual([]);
  });
});

describe('table row', () => {
  it('reads a bolded engine row', () => {
    const row =
      '| **log-parser** (tuned data plane) | **96.4%** | **89.9%** | **81.3%** | 0 | $0 |';
    const claims = tableRowClaims(row, 'r', ENGINE);
    expect(claims.map((claim) => (claim.claim * 100).toFixed(1))).toEqual(['96.4', '89.9', '81.3']);
  });

  it('ignores a row for a system that is not the engine', () => {
    const row = '| drain-ts (library defaults) | 56.3% | 41.2% | 42.9% | 0 | $0 |';
    expect(tableRowClaims(row, 'r', ENGINE)).toEqual([]);
  });
});

describe('reference row', () => {
  it('reads a row whose percentages are only partly bolded', () => {
    const row =
      '| **log-parser (deterministic)** | — | 16 corpora | **96.4%** | **89.9%** | **81.3%** | this harness |';
    expect(
      referenceRowClaims(row, 'e', ENGINE).map((claim) => (claim.claim * 100).toFixed(1)),
    ).toEqual(['96.4', '89.9', '81.3']);
  });

  it('keeps reading when the bold markers are absent', () => {
    const row =
      '| **log-parser (deterministic)** | — | 16 corpora | 96.4% | 89.9% | 81.3% | this harness |';
    expect(referenceRowClaims(row, 'e', ENGINE)).toHaveLength(3);
  });
});

describe('per-corpus pairs', () => {
  it('prices both sides of each arrow', () => {
    const section =
      'The gains are concentrated where the defaults fail outright — HDFS 0.0% → 100.0%.';
    const claims = perCorpusClaims(section, 'r', ENGINE, BASELINE);
    expect(claims).toHaveLength(2);
    expect(claims[0]).toMatchObject({ where: 'r: HDFS baseline FTA', claim: 0, measured: 0 });
    expect(claims[1]).toMatchObject({ where: 'r: HDFS FTA', claim: 1, measured: 1 });
  });

  it('reads a pair whose left side names several corpora', () => {
    const section = 'HDFS, Apache 0.0% → 100.0%';
    const claims = perCorpusClaims(section, 'r', ENGINE, BASELINE);
    expect(claims.map((claim) => claim.where)).toEqual(['r: HDFS baseline FTA', 'r: HDFS FTA']);
  });

  it('reads a pair the paragraph wrapped in the middle', () => {
    const section = 'the defaults fail outright — HDFS\n0.0% → 100.0%.';
    expect(perCorpusClaims(section, 'r', ENGINE, BASELINE).map((claim) => claim.where)).toEqual([
      'r: HDFS baseline FTA',
      'r: HDFS FTA',
    ]);
  });

  it('skips a dataset the artefact does not contain instead of failing on it', () => {
    expect(perCorpusClaims('Nowhere 1.0% → 2.0%', 'r', ENGINE, BASELINE)).toEqual([]);
  });

  it('reports an unpredictable baseline as unmeasurable, not as a mismatch', () => {
    const claims = perCorpusClaims('HDFS 0.0% → 100.0%', 'r', ENGINE, undefined);
    expect(claims.filter((claim) => Number.isNaN(claim.measured))).toHaveLength(1);
    expect(compareClaims(claims)).toEqual([]);
  });
});

describe('delta', () => {
  it('subtracts the baseline from the engine', () => {
    const claims = deltaClaim(
      '16 of 16 corpora improve on the library defaults at equal cost, by **+38.4pp of macro FTA**.',
      'r',
      ENGINE,
      BASELINE,
    );
    expect(claims[0]?.measured).toBeCloseTo(0.8128888 - 0.429, 6);
  });

  it('does not mistake a mechanism`s own delta for the headline delta', () => {
    const section =
      'equal cost, by **+38.4pp of macro FTA**.\nThey are worth **+1.23pp of macro FTA**.';
    expect(deltaClaim(section, 'r', ENGINE, BASELINE)[0]?.claim).toBeCloseTo(0.384, 6);
  });

  it('has nothing to compare when the baseline did not run', () => {
    expect(
      deltaClaim('at equal cost, by **+38.4pp of macro FTA**.', 'r', ENGINE, undefined),
    ).toEqual([]);
  });
});

describe('comparison', () => {
  it('accepts a figure that differs only beyond the printed precision', () => {
    const claims = headlineClaims('macro GA 96.4% / PA 89.9% / FTA 81.3%', 'r', ENGINE);
    expect(compareClaims(claims)).toEqual([]);
  });

  it('catches the reference row this gate was written for', () => {
    // Verbatim from `docs/evaluation.md` before the round that added this check: the
    // engine had moved to 96.4 / 89.9 / 81.3 and the table still said 95.7 / 87.2 / 78.8.
    const stale =
      '| **log-parser (deterministic)** | — | 16 corpora | 95.7% | **87.2%** | **78.8%** | this harness, 0 tokens |';
    const mismatches = compareClaims(referenceRowClaims(stale, 'e', ENGINE));
    expect(mismatches).toHaveLength(3);
    expect(mismatches[0]).toEqual({
      where: 'e: reference GA',
      claim: '95.7%',
      measured: '96.4%',
    });
  });

  it('catches a stale result, and a stale baseline, on either side of the arrow', () => {
    expect(
      compareClaims(perCorpusClaims('Hadoop 35.1% → 62.8%', 'r', ENGINE, BASELINE)).map(
        (mismatch) => mismatch.where,
      ),
    ).toEqual(['r: Hadoop FTA']);
    expect(
      compareClaims(perCorpusClaims('Hadoop 30.0% → 76.9%', 'r', ENGINE, BASELINE)).map(
        (mismatch) => mismatch.where,
      ),
    ).toEqual(['r: Hadoop baseline FTA']);
  });
});

describe('sections', () => {
  it('stops at the next heading so a check cannot read a neighbour`s prose', () => {
    const document =
      '### Deterministic\nmacro GA 96.4% / PA 89.9% / FTA 81.3%\n### Hybrid\nPA 43.5% → 1.2%';
    expect(sectionOf(document, '### Deterministic')).toBe(
      '\nmacro GA 96.4% / PA 89.9% / FTA 81.3%',
    );
  });

  it('reads to the end when the section is last', () => {
    expect(sectionOf('### A\nbody', '### A')).toBe('\nbody');
  });

  it('returns empty for a heading the document no longer has', () => {
    expect(sectionOf('### A\nbody', '### B')).toBe('');
  });
});
