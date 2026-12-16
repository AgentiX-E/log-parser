import { describe, expect, it } from 'vitest';

import {
  SCOPE_PER_CORPUS_2K,
  SCOPE_SOURCE_URL,
  SCOPE_MACRO_PUBLISHED,
  macroOf,
  headToHead,
  renderHeadToHeadMarkdown,
  renderHeadToHeadSvg,
  type EngineDataset,
  type ScopeRow,
} from './head-to-head.js';

function eng(dataset: string, fta: number, pa: number): EngineDataset {
  return { dataset, fta, pa, ga: fta };
}
function scope(dataset: string, fta: number, pa: number): ScopeRow {
  return { dataset, fta, pa, ga: fta };
}

describe('SCOPE per-corpus transcription', () => {
  it('covers all 16 logHub-2k corpora exactly once', () => {
    const names = SCOPE_PER_CORPUS_2K.map((row) => row.dataset);
    expect(names.length).toBe(16);
    expect(new Set(names).size).toBe(16);
    for (const required of ['HDFS', 'Hadoop', 'Mac', 'Android', 'Windows', 'Proxifier']) {
      expect(names).toContain(required);
    }
  });

  it('cites the author README, not a third-party leaderboard aggregate', () => {
    expect(SCOPE_SOURCE_URL).toMatch(/github\.com\/Fan-Dongyi\/scopeLog/);
  });

  // Transcription guard — the whole point of the 2026-12-16 bug hunt. Shifting
  // one column (GA pasted into FTA) produced a plausible "0 engine wins".
  // Recomputing the published macros from the rows makes that class of error
  // fail CI instead of reaching a document.
  it('recomputes the published FTA macro from the per-corpus rows', () => {
    expect(macroOf(SCOPE_PER_CORPUS_2K, 'fta')).toBeCloseTo(SCOPE_MACRO_PUBLISHED.fta, 4);
  });

  it('recomputes the published PA macro from the per-corpus rows', () => {
    expect(macroOf(SCOPE_PER_CORPUS_2K, 'pa')).toBeCloseTo(SCOPE_MACRO_PUBLISHED.pa, 4);
  });

  it('keeps every transcribed metric inside [0,1]', () => {
    for (const row of SCOPE_PER_CORPUS_2K) {
      for (const v of [row.fta, row.pa, row.ga]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('headToHead', () => {
  const scopeRows = [scope('A', 0.8, 0.9), scope('B', 0.6, 0.7)];

  it('classifies a corpus by the sign of engine-minus-scope FTA delta', () => {
    const result = headToHead([eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)], scopeRows);
    expect(result.rows.map((r) => r.verdict)).toEqual(['engine', 'scope']);
    expect(result.rows[0]!.ftaDelta).toBeCloseTo(0.1, 6);
    expect(result.rows[1]!.ftaDelta).toBeCloseTo(-0.1, 6);
  });

  it('counts engine wins, scope wins and ties', () => {
    const result = headToHead([eng('A', 0.8, 0.9), eng('B', 0.6, 0.7)], scopeRows);
    expect(result.engineWins).toBe(0);
    expect(result.scopeWins).toBe(0);
    expect(result.ties).toBe(2);
  });

  it('fails loudly when a corpus is present in one table but not the other', () => {
    // No silent skip: a mismatched corpus set would make the comparison look
    // complete while dropping a row — worse than an honest gap.
    expect(() => headToHead([eng('A', 0.9, 0.95)], scopeRows)).toThrow(/B/);
    expect(() => headToHead([eng('A', 0.9, 0.95), eng('C', 0.7, 0.8)], scopeRows)).toThrow(/B/);
  });

  it('reports engine and scope macros over the same paired rows', () => {
    const result = headToHead([eng('A', 0.9, 0.95), eng('B', 0.7, 0.75)], scopeRows);
    expect(result.engineFtaMacro).toBeCloseTo(0.8, 6);
    expect(result.scopeFtaMacro).toBeCloseTo(0.7, 6);
    expect(result.macroDelta).toBeCloseTo(0.1, 6);
  });

  it('ranks rows by FTA delta descending so the biggest gaps surface first', () => {
    const result = headToHead([eng('A', 0.81, 0.9), eng('B', 0.4, 0.6)], scopeRows);
    expect(result.rows.map((r) => r.dataset)).toEqual(['A', 'B']);
  });
});

describe('renderHeadToHeadMarkdown', () => {
  it('renders every row and a win tally derived from the result', () => {
    const result = headToHead(
      [eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)],
      [scope('A', 0.8, 0.9), scope('B', 0.6, 0.7)],
    );
    const md = renderHeadToHeadMarkdown(result);
    expect(md).toContain('| A |');
    expect(md).toContain('| B |');
    expect(md).toContain('engine wins 1');
    expect(md).toContain('SCOPE wins 1');
  });
});

describe('renderHeadToHeadSvg', () => {
  const result = headToHead(
    [eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)],
    [scope('A', 0.8, 0.9), scope('B', 0.6, 0.7)],
  );

  it('emits a valid, self-described SVG with one bar pair per corpus', () => {
    const svg = renderHeadToHeadSvg(result);
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain('</svg>');
    expect(svg).toContain('viewBox=');
    expect(svg).toContain('>A<');
    expect(svg).toContain('>B<');
  });

  it('colors an engine win red and a scope win green (Chinese market convention)', () => {
    const svg = renderHeadToHeadSvg(result);
    // Engine-win delta (+10pp) must use the up color; scope-win (-10pp) the down color.
    expect(svg).toContain('#d62728'); // red
    expect(svg).toContain('#2ca02c'); // green
  });

  it('writes the signed delta so a reader sees the margin, not just a color', () => {
    const svg = renderHeadToHeadSvg(result);
    expect(svg).toContain('+10.00pp');
    expect(svg).toContain('-10.00pp');
  });
});
