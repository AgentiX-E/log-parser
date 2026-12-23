import { describe, expect, it } from 'vitest';

import {
  accuracyCostChartClaims,
  compareClaims,
  compareCounts,
  deltaClaim,
  fullScaleClaims,
  fullScalePaths,
  fullScaleTotals,
  firstDifferingLine,
  headlineClaims,
  officialRecomputeClaims,
  pairedBootstrapMismatches,
  perCorpusClaims,
  referenceRowClaims,
  sectionOf,
  sharedDenominatorClaims,
  tableRowClaims,
  varParserProtocolMismatches,
} from './verify-numbers.js';
import { VARPARSER_PER_CORPUS_2K } from './varparser-ledger.js';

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

describe('accuracy-cost chart paragraph', () => {
  it('reads the engine FTA written in the sentence beside the chart', () => {
    const claims = accuracyCostChartClaims(
      'this engine sits at 0 tokens / 81.3% FTA, SCOPE at ~12,040 tokens/1k / 76.8% FTA.',
      'e',
      ENGINE,
    );
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({
      where: 'e: accuracy-cost chart engine FTA',
      claim: 0.813,
      measured: 0.8128888,
      places: 1,
    });
  });

  it('flags a sentence that drifted from the chart it describes', () => {
    const claims = accuracyCostChartClaims(
      'this engine sits at 0 tokens / 96.1% FTA, SCOPE at ~12,040 tokens/1k / 76.8% FTA.',
      'e',
      ENGINE,
    );
    expect(compareClaims(claims).map((mismatch) => mismatch.where)).toEqual([
      'e: accuracy-cost chart engine FTA',
    ]);
  });

  it('returns nothing when the sentence is absent', () => {
    expect(accuracyCostChartClaims('no chart paragraph here', 'e', ENGINE)).toEqual([]);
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

describe('official recompute paragraph', () => {
  const rows = VARPARSER_PER_CORPUS_2K.map((r) => ({
    dataset: r.dataset,
    ga: 0.98,
    pa: 0.997,
    fta: 0.974,
  }));
  const md =
    'the macro averages are identical: 16-corpus **GA 96.36% / PA 89.90% / FTA 81.29%** and shared\n' +
    '14-corpus **GA 98.00% / PA 99.70% / FTA 97.30%**.';

  it('reads both denominators from the official-recompute paragraph', () => {
    const claims = officialRecomputeClaims(md, 'evaluation', ENGINE, rows);
    expect(claims).toHaveLength(6);
    expect(claims.map((claim) => claim.where)).toEqual([
      'evaluation: official recompute 16-corpus GA',
      'evaluation: official recompute 16-corpus PA',
      'evaluation: official recompute 16-corpus FTA',
      'evaluation: official recompute 14-corpus GA',
      'evaluation: official recompute 14-corpus PA',
      'evaluation: official recompute 14-corpus FTA',
    ]);
    expect(compareClaims(claims).map((m) => m.where)).toEqual([
      'evaluation: official recompute 14-corpus FTA',
    ]);
  });

  it('returns no claims when the paragraph is absent', () => {
    expect(officialRecomputeClaims('no paragraph here', 'evaluation', ENGINE, rows)).toEqual([]);
  });

  it('throws when one of the fourteen shared corpora is missing', () => {
    expect(() => officialRecomputeClaims(md, 'evaluation', ENGINE, rows.slice(0, 13))).toThrow(
      /expected 14 shared corpora/,
    );
  });
});

describe('shared 14-corpus denominator', () => {
  const rows = VARPARSER_PER_CORPUS_2K.map((r) => ({
    dataset: r.dataset,
    ga: 0.9,
    pa: 0.9,
    fta: 0.8,
  }));

  it('reads the three figures from the shared-denominator sentence', () => {
    const md =
      'On the shared 14-corpus denominator the engine reads **GA 90.00% / PA 90.00% / FTA 80.00%**';
    const claims = sharedDenominatorClaims(md, 'evaluation', rows);
    expect(claims).toHaveLength(3);
    expect(claims.map((claim) => claim.where)).toEqual([
      'evaluation: 14-corpus GA',
      'evaluation: 14-corpus PA',
      'evaluation: 14-corpus FTA',
    ]);
    expect(compareClaims(claims)).toEqual([]);
  });

  it('catches a stale 14-corpus claim against the measured shared-corpus means', () => {
    const md =
      'On the shared 14-corpus denominator the engine reads **GA 96.98% / PA 90.41% / FTA 82.94%**';
    const mismatches = compareClaims(sharedDenominatorClaims(md, 'evaluation', rows));
    expect(mismatches.map((m) => m.claim)).toEqual(['96.98%', '90.41%', '82.94%']);
  });

  it('returns no claims when the sentence is absent', () => {
    expect(sharedDenominatorClaims('no sentence here', 'evaluation', rows)).toEqual([]);
  });

  it('throws when the artefact is missing one of the 14 shared corpora', () => {
    expect(() =>
      sharedDenominatorClaims(
        'On the shared 14-corpus denominator the engine reads **GA 90.00% / PA 90.00% / FTA 80.00%**',
        'evaluation',
        rows.slice(0, 13),
      ),
    ).toThrow(/14 shared corpora/);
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

/** Two corpora, as `full-scale-*.json` states them. */
const FULL = [
  { dataset: 'HDFS', lines: 11167740, batches: 224, templates: 49, denied: 0, unmatched: 0 },
  { dataset: 'Apache', lines: 51978, batches: 2, templates: 33, denied: 0, unmatched: 0 },
] as const;

/** The same table as `full-scale.ts` renders it, pasted into a document. */
const TABLE = [
  '| Dataset | Lines | Batches | Templates | Denied | Unmatched | Lines/s | Peak RSS |',
  '|---|---:|---:|---:|---:|---:|---:|---:|',
  '| HDFS | 11,167,740 | 224 | 49 | 0 | 0 | 12,498 | 422 MB |',
  '| Apache | 51,978 | 2 | 33 | 0 | 0 | 11,085 | 619 MB |',
  '| **All** | **11,219,718** | — | — | **0** | **0** | 11,394 | — |',
].join('\n');

describe('full-scale table', () => {
  it('reads every count in every row, and nothing that is a rate', () => {
    const claims = fullScaleClaims(TABLE, FULL);
    expect(claims).toHaveLength(10);
    expect(claims.map((claim) => claim.measured)).toContain(11167740);
    // A rate describes the machine, so it is printed and not gated.
    expect(claims.some((claim) => claim.where.includes('lines/s'))).toBe(false);
    expect(compareCounts(claims)).toEqual([]);
  });

  it('reads a prettier-aligned table as well as the rendered one', () => {
    // docs/evaluation.md is formatted with padded cells; the renderer emits single
    // spaces. A gate that only accepts one of the two silently skips every row.
    const aligned = TABLE.replace(
      '| HDFS | 11,167,740 | 224 | 49 | 0 | 0 | 12,498 | 422 MB |',
      '| HDFS        |     11,167,740 |     224 |        49 |      0 |          0 |  12,498 |   422 MB |',
    ).replace(
      '| **All** | **11,219,718** | — | — | **0** | **0** | 11,394 | — |',
      '| **All**     | **11,219,718** | — | — | **0** | **0** | 11,394 | — |',
    );
    const claims = fullScaleClaims(aligned, FULL);
    expect(claims).toHaveLength(10);
    expect(compareCounts(claims)).toEqual([]);
    expect(compareCounts(fullScaleTotals(aligned, FULL))).toEqual([]);
  });

  it('catches a template count that drifted by one — a count is not rounded', () => {
    // The whole reason counts do not reuse the percentage comparison: 33 and 32 both
    // print as `33%`-ish one place in, and this gate must see the difference.
    const stale = TABLE.replace('| Apache | 51,978 | 2 | 33 |', '| Apache | 51,978 | 2 | 32 |');
    expect(compareCounts(fullScaleClaims(stale, FULL))).toEqual([
      {
        where: 'docs/evaluation.md §full scale: Apache templates',
        claim: '32',
        measured: '33',
      },
    ]);
  });

  it('fails when the table describes fewer corpora than the run — a row that never grew', () => {
    const short = TABLE.split('\n')
      .filter((line) => !line.startsWith('| Apache |'))
      .join('\n');
    expect(() => fullScaleClaims(short, FULL)).toThrow(/describes 1 of 2 corpora/);
  });

  it('fails when a cell is not a count, because a reader that cannot read is broken', () => {
    const prose = TABLE.replace('| 33 |', '| thirty-three |');
    expect(() => fullScaleClaims(prose, FULL)).toThrow(/templates cell is not a count/);
  });

  it('sums the totals row instead of trusting it', () => {
    expect(compareCounts(fullScaleTotals(TABLE, FULL))).toEqual([]);
    const wrong = TABLE.replace('**11,219,718**', '**11,167,740**');
    expect(compareCounts(fullScaleTotals(wrong, FULL))).toEqual([
      {
        where: 'docs/evaluation.md §full scale: total lines',
        claim: '11167740',
        measured: '11219718',
      },
    ]);
  });

  it('reads nothing when the totals row is absent rather than inventing one', () => {
    const headless = TABLE.split('\n')
      .filter((line) => !line.startsWith('| **All**'))
      .join('\n');
    expect(fullScaleTotals(headless, FULL)).toEqual([]);
  });
});

describe('full-scale mode', () => {
  it('defaults to the three group artefacts when no --json is given', () => {
    expect(fullScalePaths(['--full-scale'])).toEqual([
      'benchmark/results/full-scale-a.json',
      'benchmark/results/full-scale-b.json',
      'benchmark/results/full-scale-c.json',
    ]);
  });

  it('reads the flag as a flag, never as a filename', () => {
    // The first version did `argv[argv.indexOf('--json') + 1]` and, with the flag absent,
    // took `argv[0]` — the mode flag — for a path and crashed on `open('--full-scale')`.
    expect(fullScalePaths(['--full-scale'])).not.toContain('--full-scale');
    expect(fullScalePaths(['--full-scale', '--json', 'x.json,y.json'])).toEqual([
      'x.json',
      'y.json',
    ]);
  });
});

describe('firstDifferingLine', () => {
  it('reports no difference for identical charts', () => {
    expect(firstDifferingLine('<svg>\n<g/>\n</svg>\n', '<svg>\n<g/>\n</svg>\n')).toBeNull();
  });

  it('reports the 1-based line where a copy went stale', () => {
    expect(
      firstDifferingLine(
        '<svg>\n<text>67.5%</text>\n</svg>\n',
        '<svg>\n<text>81.4%</text>\n</svg>\n',
      ),
    ).toBe(2);
  });

  it('reports a missing trailing line as a difference, not as equality', () => {
    // The trailing newline is the third line, so a document that lost it differs
    // at line 3 rather than being declared equal.
    expect(firstDifferingLine('<svg>\n</svg>\n', '<svg>\n</svg>')).toBe(3);
  });

  it('does not report a difference for two empty documents', () => {
    expect(firstDifferingLine('', '')).toBeNull();
  });
});

describe('paired bootstrap interval table', () => {
  const report = {
    varparser: {
      fta: { observed: 0.0043, ciLow: -0.0414, ciHigh: 0.0427, pValue: 0.86 },
      pa: { observed: -0.0229, ciLow: -0.1181, ciHigh: 0.0583, pValue: 0.6992 },
    },
    scope: {
      fta: { observed: 0.0494, ciLow: 0.001, ciHigh: 0.0918, pValue: 0.0623 },
      pa: { observed: -0.0115, ciLow: -0.1094, ciHigh: 0.0643, pValue: 0.7805 },
    },
  };
  const table = [
    '| Comparison | Corpora | Metric | Observed | 95% CI | p (exact sign-flip) |',
    '| --- | ---: | --- | ---: | --- | ---: |',
    '| VarParser | 14 | FTA | +0.43pp | [-4.14pp, +4.27pp] | 0.8600 |',
    '| VarParser | 14 | PA | -2.29pp | [-11.81pp, +5.83pp] | 0.6992 |',
    '| SCOPE | 16 | FTA | +4.94pp | [+0.10pp, +9.18pp] | 0.0623 |',
    '| SCOPE | 16 | PA | -1.15pp | [-10.94pp, +6.43pp] | 0.7805 |',
  ].join('\n');

  it('accepts a table that matches the bootstrap artefact', () => {
    expect(pairedBootstrapMismatches(table, 'evaluation', report)).toEqual([]);
  });

  it('catches a stale interval bound', () => {
    const stale = table.replace('[-4.14pp, +4.27pp]', '[-4.20pp, +4.27pp]');
    const mismatches = pairedBootstrapMismatches(stale, 'evaluation', report);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]!.where).toBe('evaluation: VarParser FTA');
    expect(mismatches[0]!.claim).toBe(
      '| VarParser | 14 | FTA | +0.43pp | [-4.20pp, +4.27pp] | 0.8600 |',
    );
    expect(mismatches[0]!.measured).toBe(
      '| VarParser | 14 | FTA | +0.43pp | [-4.14pp, +4.27pp] | 0.8600 |',
    );
  });

  it('flags a missing row instead of silently skipping it', () => {
    const missing = table
      .split('\n')
      .filter((line) => !line.includes('SCOPE | 16 | PA'))
      .join('\n');
    const mismatches = pairedBootstrapMismatches(missing, 'evaluation', report);
    expect(mismatches.map((m) => m.where)).toEqual(['evaluation: SCOPE PA']);
    expect(mismatches[0]!.measured).toBe('row missing');
  });
});

describe('evaluation-protocol parity table', () => {
  const report = {
    canonical14: { ga: 0.9698, pa: 0.9041, fta: 0.8294 },
    canonical16: { ga: 0.9673, pa: 0.9059, fta: 0.8176 },
    protocol14: { ga: 0.9736, pa: 0.9488, fta: 0.8811 },
    protocol16: { ga: 0.9632, pa: 0.9493, fta: 0.8747 },
    varparserPublished: { ga: 0.922, pa: 0.927, fta: 0.826 },
  };
  const table = [
    '| Protocol | Corpora | GA | PA | FTA |',
    '| --- | ---: | ---: | ---: | ---: |',
    '| Canonical TA-Eval-Rep (exact template strings) | 14 | 96.98% | 90.41% | 82.94% |',
    '| Canonical TA-Eval-Rep (exact template strings) | 16 | 96.73% | 90.59% | 81.76% |',
    '| VarParser-protocol canonicalisation (`process_template`, both columns) | 14 | 97.36% | 94.88% | 88.11% |',
    '| VarParser-protocol canonicalisation (`process_template`, both columns) | 16 | 96.32% | 94.93% | 87.47% |',
    '| VarParser Table 1 (published, 14 corpora) | 14 | 92.20% | 92.70% | 82.60% |',
  ].join('\n');

  it('accepts a table reconstructed from the protocol artefact', () => {
    expect(varParserProtocolMismatches(table, 'evaluation', report)).toEqual([]);
  });

  it('catches a stale protocol value and a missing corpus row', () => {
    const stale = table.replace('97.36%', '96.36%');
    expect(varParserProtocolMismatches(stale, 'evaluation', report)[0]!.where).toBe(
      'evaluation: protocol VarParser-protocol canonicalisation (`process_template`, both columns) (14)',
    );
    const missing = table
      .split('\n')
      .filter((line) => !line.includes('| Canonical TA-Eval-Rep (exact template strings) | 16 |'))
      .join('\n');
    const mismatches = varParserProtocolMismatches(missing, 'evaluation', report);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]!.measured).toBe('row missing');
  });
});
