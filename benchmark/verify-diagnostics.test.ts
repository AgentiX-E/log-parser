import { describe, expect, it } from 'vitest';

import {
  rareGroupConsistencyMismatches,
  rareGroupDocMismatches,
  reachabilityDocMismatches,
  reachabilityConsistencyMismatches,
  type ReachabilitySummary,
} from './verify-diagnostics.js';

const SUMMARY: ReachabilitySummary = {
  totalWrong: 10,
  totalReachable: 4,
  totalConflict: 1,
  kinds: { shape: 5, 'over-mask': 2, 'under-mask': 1, literal: 2 },
  reachableKinds: { shape: 0, 'over-mask': 2, 'under-mask': 1, literal: 1 },
  conflictKinds: { shape: 0, 'over-mask': 0, 'under-mask': 0, literal: 1 },
  shape: { packedToken: 3, widerWildcard: 2, inventedText: 0 },
  corpora: [
    { dataset: 'Mac', pa: 0.8, fta: 0.5, wrongLines: 10, reachableLines: 4, conflictLines: 1 },
    { dataset: 'HDFS', pa: 1, fta: 1, wrongLines: 0, reachableLines: 0, conflictLines: 0 },
  ],
};

const EVALUATION_DOC = `
### What is lost, and how much of it the annotation allows

On this release that is **4 of 10 wrong lines (40.0%) are reachable; 1 are annotation conflicts** — an upper bound.

| Kind | Wrong | Reachable | Conflict |
| \`shape\` | 5 | **0** | **0** |
| \`over-mask\` | 2 | **2** | **0** |
| \`under-mask\` | 1 | **1** | **0** |
| \`literal\` | 2 | **1** | **1** |

| Corpus | Wrong | Reachable | Conflict | PA | FTA |
| Mac | 10 | 4 | 1 | 80.0% | 50.0% |
| HDFS | 0 | 0 | 0 | 100.0% | 100.0% |
| **All** | **10** | **4** | **1** | | |

### Where the unreachable lines go

| Mechanism | Lines | What it means |
| --- | ---: | --- |
| several wildcards inside one token | 3 | x |
| one wildcard over several tokens | 2 | y |
| an annotation that invents tokens | **0** | z |
`;

const README_DOC = `
### Where the remaining gap is

measured: of 10 wrong lines, 5 differ in token _count_, 2 differ in an aligned literal word, 2 mask a literal the oracle keeps, 1 keep a literal the oracle masks

The 10 wrong lines split four ways: **5 of 5
\`shape\` lines are outside** what a template can reach — while **every** \`over-mask\` line (2),
**every** \`under-mask\` line (1) and **1 of 2** \`literal\` lines are outside it too.
**4 of 10 wrong lines are reachable; 1 are annotation conflicts**.
`;

describe('reachabilityDocMismatches', () => {
  it('accepts documents whose claims match the artefact', () => {
    expect(reachabilityDocMismatches(EVALUATION_DOC, README_DOC, SUMMARY)).toEqual([]);
  });

  it('catches a stale reachability sentence', () => {
    const stale = EVALUATION_DOC.replace(
      '4 of 10 wrong lines (40.0%)',
      '5 of 10 wrong lines (50.0%)',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.some((m) => m.where.includes('reachable sentence'))).toBe(true);
  });

  it('catches a stale taxonomy row in the evaluation document', () => {
    const stale = EVALUATION_DOC.replace(
      '| `over-mask` | 2 | **2** | **0** |',
      '| `over-mask` | 3 | **3** | **0** |',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: over-mask wrong');
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: over-mask reachable');
  });

  it('catches a stale per-corpus row', () => {
    const stale = EVALUATION_DOC.replace(
      '| Mac | 10 | 4 | 1 | 80.0% | 50.0% |',
      '| Mac | 10 | 4 | 1 | 77.0% | 50.0% |',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: Mac PA');
  });

  it('catches a per-corpus conflict count that dropped out', () => {
    const stale = EVALUATION_DOC.replace(
      '| Mac | 10 | 4 | 1 | 80.0% | 50.0% |',
      '| Mac | 10 | 4 | 0 | 80.0% | 50.0% |',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: Mac conflict');
  });

  it('catches a stale conflict sentence and conflict column', () => {
    const stale = EVALUATION_DOC.replace(
      'are reachable; 1 are annotation conflicts',
      'are reachable; 0 are annotation conflicts',
    ).replace('| `literal` | 2 | **1** | **1** |', '| `literal` | 2 | **1** | **0** |');
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toEqual(
      expect.arrayContaining([
        'evaluation.md: conflict sentence',
        'evaluation.md: literal conflict',
      ]),
    );
  });

  it('catches a stale README conflict sentence', () => {
    const stale = README_DOC.replace(
      '**4 of 10 wrong lines are reachable; 1 are annotation conflicts**',
      '**4 of 10 wrong lines are reachable; 0 are annotation conflicts**',
    );
    const mismatches = reachabilityDocMismatches(EVALUATION_DOC, stale, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('README.md: conflict total');
  });

  it('catches stale README totals and bucket counts', () => {
    const stale = README_DOC.replace('of 10 wrong lines', 'of 11 wrong lines').replace(
      '**1 of 2** `literal` lines',
      '**2 of 2** `literal` lines',
    );
    const mismatches = reachabilityDocMismatches(EVALUATION_DOC, stale, SUMMARY);
    expect(mismatches.some((m) => m.where.includes('README.md: taxonomy total'))).toBe(true);
    expect(mismatches.some((m) => m.where.includes('README.md: outside literal'))).toBe(true);
  });

  it('catches a README shape sentence that says every shape line is outside', () => {
    const partial: ReachabilitySummary = {
      ...SUMMARY,
      reachableKinds: { ...SUMMARY.reachableKinds, shape: 1 },
    };
    const mismatches = reachabilityDocMismatches(EVALUATION_DOC, README_DOC, partial);
    expect(mismatches.map((m) => m.where)).toContain('README.md: shape outside');
  });

  it('fails loudly when a document lost the claims (reader broken, not a pass)', () => {
    expect(() => reachabilityDocMismatches('nothing here', README_DOC, SUMMARY)).toThrow(
      /found no reachability/,
    );
  });
});

describe('reachabilityConsistencyMismatches', () => {
  it('accepts a pa-diagnosis table that agrees with the reachability ledger', () => {
    expect(
      reachabilityConsistencyMismatches(SUMMARY.kinds, SUMMARY.kinds, SUMMARY.totalWrong),
    ).toEqual([]);
  });

  it('catches a taxonomy that no longer matches the reachability artefact', () => {
    const mismatches = reachabilityConsistencyMismatches(
      SUMMARY.kinds,
      { ...SUMMARY.kinds, 'over-mask': 9 },
      SUMMARY.totalWrong,
    );
    expect(mismatches.map((m) => m.where)).toContain('pa-diagnosis: over-mask');
  });

  it('catches a kind sum that no longer equals the wrong-line total', () => {
    const mismatches = reachabilityConsistencyMismatches(
      SUMMARY.kinds,
      { shape: 1, 'over-mask': 1, 'under-mask': 1, literal: 1 },
      SUMMARY.totalWrong,
    );
    expect(mismatches.map((m) => m.where)).toContain('pa-diagnosis: wrong-line sum');
  });
});

describe('rareGroupDocMismatches', () => {
  const artefact = {
    systems: [
      {
        macro: {
          rare: { ga: 0.9834, fta: 0.9838 },
          frequent: { ga: 1, fta: 1 },
          rareGroups: 906,
          frequentGroups: 456,
          rareLines: 1386,
          totalLines: 32000,
          rareWrongLines: 21,
          frequentWrongLines: 0,
          rareCorpora: 15,
          frequentCorpora: 16,
        },
        corpora: [
          { dataset: 'HPC', rareLines: 35, rare: { fta: 0.8571 }, frequent: { fta: 1 } },
          { dataset: 'Mac', rareLines: 410, rare: { fta: 0.9684 }, frequent: { fta: 1 } },
        ],
      },
    ],
  };
  const doc = `The engine reads **FTA 98.38% on rare oracle groups versus 100.00% on frequent ones — a
1.62pp gap** that the published 99.16% macro hides. The rare macro covers the 15 corpora
that contain a rare group; Apache has none and is excluded rather than averaged in as
zero. There are 906 rare templates (66.5% of all 1,362) but only 1,386 rare lines (4.33%
of 32,000); extremes such as HPC (rare 85.71% vs frequent 100.00%) and Mac (rare 96.84%
vs frequent 100.00%) sit entirely under the headline number. All 21 lines the engine
still gets wrong are rare-group lines (0 frequent), and only 2 of those are reachable.`;

  it('accepts a rare-group paragraph that matches the artefact', () => {
    expect(rareGroupDocMismatches(doc, artefact)).toEqual([]);
  });

  it('catches stale rare macro, template share and wrong-line split', () => {
    const stale = doc
      .replace('FTA 98.38%', 'FTA 73.20%')
      .replace('66.5% of all 1,362', '65.0% of all 1,362')
      .replace('All 21 lines', 'All 18 lines');
    const mismatches = rareGroupDocMismatches(stale, artefact);
    expect(mismatches.map((m) => m.where)).toEqual(
      expect.arrayContaining([
        'evaluation.md: rare FTA',
        'evaluation.md: rare template share',
        'evaluation.md: rare wrong lines',
      ]),
    );
  });

  it('catches a stale extreme corpus', () => {
    const stale = doc.replace('HPC (rare 85.71%', 'HPC (rare 66.67%');
    expect(rareGroupDocMismatches(stale, artefact).map((m) => m.where)).toContain(
      'evaluation.md: HPC rare FTA',
    );
  });

  it('reports a missing rare sentence instead of passing it', () => {
    const mismatches = rareGroupDocMismatches('nothing here', artefact);
    expect(mismatches.length).toBeGreaterThan(0);
    expect(mismatches.every((m) => m.claim === '(missing)')).toBe(true);
  });
});

describe('rareGroupConsistencyMismatches', () => {
  it('agrees when rare plus frequent wrong lines equal the reachability total', () => {
    expect(
      rareGroupConsistencyMismatches({ rareWrongLines: 21, frequentWrongLines: 0 }, 21),
    ).toEqual([]);
  });

  it('catches a stratum ledger that does not add up to the wrong-line total', () => {
    const mismatches = rareGroupConsistencyMismatches(
      { rareWrongLines: 19, frequentWrongLines: 0 },
      21,
    );
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatchObject({ where: 'rare-group: wrong-line sum' });
  });
});
