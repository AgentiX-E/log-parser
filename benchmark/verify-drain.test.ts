import { describe, expect, it } from 'vitest';

import {
  officialDrainMismatches,
  officialDrainRow,
  publishedRq2Sentence,
  type OfficialDrainReport,
} from './verify-drain.js';

const report: OfficialDrainReport = {
  official: { commit: 'ac4aad2ea86f561e5a0acbc6587fa28b487259f9' },
  macro14: { ga: 0.8531, pa: 0.3113, fta: 0.2795 },
  macro16: { ga: 0.8657, pa: 0.3266, fta: 0.3112 },
  publishedRq2: {
    comparedCells: 42,
    tolerance: 0.001,
    discrepancies: [
      { dataset: 'HDFS', metric: 'pa', published: 0.5, rerun: 0.3545 },
      { dataset: 'HDFS', metric: 'fta', published: 0.323, rerun: 0.266667 },
    ],
  },
};

function documentWith(rows: readonly string[], sentence = publishedRq2Sentence(report)): string {
  return [
    '### The reference baseline, re-run',
    '',
    '| System | Corpora | GA | PA | FTA |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    `The re-run reproduces the official RQ2 table on ${sentence ?? ''}`,
    '',
  ].join('\n');
}

function rows(): string[] {
  return [
    officialDrainRow(report.official.commit, 14, report.macro14),
    officialDrainRow(report.official.commit, 16, report.macro16),
  ];
}

describe('officialDrainMismatches', () => {
  it('accepts a document whose rows and RQ2 sentence match the rerun artefact', () => {
    expect(officialDrainMismatches(documentWith(rows()), 'docs/evaluation.md', report)).toEqual([]);
  });

  it('catches a stale number in a published row', () => {
    const stale = officialDrainRow(report.official.commit, 14, report.macro14).replace(
      '31.13%',
      '31.14%',
    );
    const markdown = documentWith([
      stale,
      officialDrainRow(report.official.commit, 16, report.macro16),
    ]);
    const mismatches = officialDrainMismatches(markdown, 'docs/evaluation.md', report);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.where).toContain('14-corpus macro');
    expect(mismatches[0]?.claim).toContain('31.14%');
    expect(mismatches[0]?.measured).toContain('31.13%');
  });

  it('accepts aligned table cells whose padding differs from the canonical row', () => {
    const padded = [
      '| Official Python Drain (`ac4aad2`) |      14 | 85.31% | 31.13% | 27.95% |',
      '| Official Python Drain (`ac4aad2`) |      16 | 86.57% | 32.66% | 31.12% |',
    ];
    expect(officialDrainMismatches(documentWith(padded), 'docs/evaluation.md', report)).toEqual([]);
  });

  it('reports a missing row instead of silently skipping the check', () => {
    const markdown = documentWith([officialDrainRow(report.official.commit, 16, report.macro16)]);
    const mismatches = officialDrainMismatches(markdown, 'docs/evaluation.md', report);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.measured).toBe('row missing');
    expect(mismatches[0]?.claim).toContain('| 14 |');
  });

  it('catches a stale RQ2 comparison sentence', () => {
    const markdown = documentWith(
      rows(),
      'on 41 of 42 shared-corpus cells within 0.001; exceptions: HDFS PA 0.500 vs 0.354, HDFS FTA 0.323 vs 0.267.',
    );
    const mismatches = officialDrainMismatches(markdown, 'docs/evaluation.md', report);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]?.where).toContain('RQ2 comparison');
    expect(mismatches[0]?.measured).toBe('sentence missing or stale');
  });
});
