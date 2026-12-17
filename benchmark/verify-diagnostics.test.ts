import { describe, expect, it } from 'vitest';

import {
  reachabilityDocMismatches,
  reachabilityConsistencyMismatches,
  type ReachabilitySummary,
} from './verify-diagnostics.js';

const SUMMARY: ReachabilitySummary = {
  totalWrong: 10,
  totalReachable: 4,
  kinds: { shape: 5, 'over-mask': 2, 'under-mask': 1, literal: 2 },
  reachableKinds: { shape: 0, 'over-mask': 2, 'under-mask': 1, literal: 1 },
  shape: { packedToken: 3, widerWildcard: 2, inventedText: 0 },
  corpora: [
    { dataset: 'Mac', pa: 0.8, fta: 0.5, wrongLines: 10, reachableLines: 4 },
    { dataset: 'HDFS', pa: 1, fta: 1, wrongLines: 0, reachableLines: 0 },
  ],
};

const EVALUATION_DOC = `
### What is lost, and how much of it the annotation allows

On this release that is **4 of 10 wrong lines (40.0%) are reachable** — an upper bound.

| Kind | Wrong | Reachable |
| \`shape\` | 5 | **0** |
| \`over-mask\` | 2 | **2** |
| \`under-mask\` | 1 | **1** |
| \`literal\` | 2 | **1** |

| Corpus | Wrong | Reachable | PA | FTA |
| Mac | 10 | 4 | 80.0% | 50.0% |
| HDFS | 0 | 0 | 100.0% | 100.0% |
| **All** | **10** | **4** | | |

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

The 10 wrong lines split in two: **5 of 5
\`shape\` lines are outside** what a template can reach — while **every** \`over-mask\` line (2),
**every** \`under-mask\` line (1) and **1 of 2** \`literal\` lines are inside it.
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
      '| `over-mask` | 2 | **2** |',
      '| `over-mask` | 3 | **3** |',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: over-mask wrong');
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: over-mask reachable');
  });

  it('catches a stale per-corpus row', () => {
    const stale = EVALUATION_DOC.replace(
      '| Mac | 10 | 4 | 80.0% | 50.0% |',
      '| Mac | 10 | 4 | 77.0% | 50.0% |',
    );
    const mismatches = reachabilityDocMismatches(stale, README_DOC, SUMMARY);
    expect(mismatches.map((m) => m.where)).toContain('evaluation.md: Mac PA');
  });

  it('catches stale README totals and bucket counts', () => {
    const stale = README_DOC.replace('of 10 wrong lines', 'of 11 wrong lines').replace(
      '**1 of 2** `literal` lines',
      '**2 of 2** `literal` lines',
    );
    const mismatches = reachabilityDocMismatches(EVALUATION_DOC, stale, SUMMARY);
    expect(mismatches.some((m) => m.where.includes('README.md: taxonomy total'))).toBe(true);
    expect(mismatches.some((m) => m.where.includes('README.md: reachable literal'))).toBe(true);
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
