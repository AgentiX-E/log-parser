import { describe, expect, it } from 'vitest';

import type { EngineDataset } from './head-to-head.js';
import {
  VARPARSER_FTA_ROW_MACRO,
  VARPARSER_PER_CORPUS_2K,
  VARPARSER_PUBLISHED,
  VARPARSER_SOURCE_URL,
  compareToVarParser,
  renderVarParserMarkdown,
  renderVarParserSvg,
  selectVarParserCorpora,
  verifyVarParserTranscription,
  type VarParserRow,
} from './varparser-ledger.js';

function eng(dataset: string, fta: number, pa: number): EngineDataset {
  return { dataset, fta, pa, ga: fta };
}

function row(dataset: string, fta: number, pa: number): VarParserRow {
  return { dataset, fta, pa, ga: fta };
}

describe('VarParser per-corpus transcription', () => {
  it('covers the 14 Loghub-2k corpora exactly once (no Android, no Windows)', () => {
    const names = VARPARSER_PER_CORPUS_2K.map((r) => r.dataset);
    expect(names).toHaveLength(14);
    expect(new Set(names).size).toBe(14);
    expect(names).not.toContain('Android');
    expect(names).not.toContain('Windows');
    for (const required of ['HDFS', 'Hadoop', 'Mac', 'Proxifier', 'Thunderbird']) {
      expect(names).toContain(required);
    }
  });

  it('cites the primary arXiv record, not a third-party aggregate', () => {
    expect(VARPARSER_SOURCE_URL).toMatch(/arxiv\.org\/abs\/2601\.22676/);
  });

  it('keeps every transcribed metric inside [0,1]', () => {
    for (const r of VARPARSER_PER_CORPUS_2K) {
      for (const v of [r.ga, r.pa, r.fta]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('recomputes the printed PA average from the per-corpus rows', () => {
    const report = verifyVarParserTranscription();
    expect(report.pa).toBeCloseTo(VARPARSER_PUBLISHED.pa, 4);
  });

  it('recomputes the printed GA average at its one-decimal precision', () => {
    const report = verifyVarParserTranscription();
    // 92.15 rounds to the printed 92.2 at one decimal place.
    expect((report.ga * 100).toFixed(1)).toBe((VARPARSER_PUBLISHED.ga * 100).toFixed(1));
  });

  it('pins the per-corpus FTA mean and records the printed-average discrepancy', () => {
    const report = verifyVarParserTranscription();
    // The 14 printed FTA cells average 82.507%, not the printed Average row 82.6%.
    // That 0.09pp gap is larger than one-decimal rounding (±0.05pp) can explain, so
    // the guard records it rather than hiding it: a transcription bug must fail here.
    expect(report.fta).toBeCloseTo(VARPARSER_FTA_ROW_MACRO, 6);
    expect(report.fta).toBeCloseTo(0.825071, 5);
    expect(report.ftaGap).toBeCloseTo(VARPARSER_PUBLISHED.fta - VARPARSER_FTA_ROW_MACRO, 6);
    expect(report.ftaGap).toBeGreaterThan(5e-4);
  });

  it('fails loudly on a shifted column or a dropped row', () => {
    const shifted = VARPARSER_PER_CORPUS_2K.map((r, i) => (i === 1 ? { ...r, fta: r.pa } : r));
    expect(() => verifyVarParserTranscription(shifted)).toThrow(/transcription guard failed/);
    expect(() => verifyVarParserTranscription(VARPARSER_PER_CORPUS_2K.slice(0, 13))).toThrow(/14/);
  });
});

describe('selectVarParserCorpora', () => {
  it('keeps only the 14 shared corpora in VarParser table order', () => {
    const engineRows = [
      ...VARPARSER_PER_CORPUS_2K.map((r) => eng(r.dataset, 0.8, 0.9)),
      eng('Android', 0.6, 0.7),
      eng('Windows', 0.6, 0.7),
    ];
    const selected = selectVarParserCorpora(engineRows);
    expect(selected).toHaveLength(14);
    expect(selected.map((r) => r.dataset)).toEqual(VARPARSER_PER_CORPUS_2K.map((r) => r.dataset));
  });

  it('throws when the engine artefact is missing a shared corpus', () => {
    const engineRows = VARPARSER_PER_CORPUS_2K.filter((r) => r.dataset !== 'Proxifier').map((r) =>
      eng(r.dataset, 0.8, 0.9),
    );
    expect(() => selectVarParserCorpora(engineRows)).toThrow(/Proxifier/);
  });
});

describe('compareToVarParser', () => {
  const varparserRows = [row('A', 0.8, 0.9), row('B', 0.6, 0.7)];

  it('classifies a corpus by the sign of engine-minus-varparser FTA delta', () => {
    const result = compareToVarParser([eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)], varparserRows);
    expect(result.rows.map((r) => r.verdict)).toEqual(['engine', 'varparser']);
    expect(result.rows[0]!.ftaDelta).toBeCloseTo(0.1, 6);
    expect(result.rows[1]!.ftaDelta).toBeCloseTo(-0.1, 6);
  });

  it('counts wins, losses and ties', () => {
    const result = compareToVarParser([eng('A', 0.8, 0.9), eng('B', 0.6, 0.7)], varparserRows);
    expect(result.engineWins).toBe(0);
    expect(result.varparserWins).toBe(0);
    expect(result.ties).toBe(2);
  });

  it('fails loudly on a corpus-set mismatch', () => {
    expect(() => compareToVarParser([eng('A', 0.9, 0.95)], varparserRows)).toThrow(/B/);
  });

  it('reports macros over the same paired rows and keeps the printed-average delta', () => {
    const engineRows = VARPARSER_PER_CORPUS_2K.map((r) => eng(r.dataset, r.fta + 0.01, r.pa));
    const result = compareToVarParser(engineRows);
    expect(result.engineFtaMacro).toBeCloseTo(VARPARSER_FTA_ROW_MACRO + 0.01, 6);
    expect(result.varparserFtaMacro).toBeCloseTo(VARPARSER_FTA_ROW_MACRO, 6);
    expect(result.macroDelta).toBeCloseTo(0.01, 6);
    expect(result.varparserPublishedFta).toBe(VARPARSER_PUBLISHED.fta);
    expect(result.publishedMacroDelta).toBeCloseTo(
      VARPARSER_FTA_ROW_MACRO + 0.01 - VARPARSER_PUBLISHED.fta,
      6,
    );
  });

  it('ranks rows by FTA delta descending', () => {
    const result = compareToVarParser([eng('A', 0.81, 0.9), eng('B', 0.4, 0.6)], varparserRows);
    expect(result.rows.map((r) => r.dataset)).toEqual(['A', 'B']);
  });
});

describe('renderVarParserMarkdown', () => {
  it('renders every row, the tally and the printed-average discrepancy note', () => {
    const result = compareToVarParser(
      [eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)],
      [row('A', 0.8, 0.9), row('B', 0.6, 0.7)],
    );
    const md = renderVarParserMarkdown(result);
    expect(md).toContain('| A |');
    expect(md).toContain('| B |');
    expect(md).toContain('engine wins 1');
    expect(md).toContain('VarParser wins 1');
    expect(md).toMatch(/82\.6%|82\.51%|discrepanc|printed Average/i);
  });
});

describe('renderVarParserSvg', () => {
  const result = compareToVarParser(
    [eng('A', 0.9, 0.95), eng('B', 0.5, 0.6)],
    [row('A', 0.8, 0.9), row('B', 0.6, 0.7)],
  );

  it('emits a valid, self-described SVG with a legend and signed deltas', () => {
    const svg = renderVarParserSvg(result);
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain('</svg>');
    expect(svg).toContain('viewBox=');
    expect(svg).toContain('>A<');
    expect(svg).toContain('VarParser');
    expect(svg).toContain('+10.00pp');
    expect(svg).toContain('-10.00pp');
  });

  it('colors an engine win red and a VarParser win green (Chinese market convention)', () => {
    const svg = renderVarParserSvg(result);
    expect(svg).toContain('#d62728');
    expect(svg).toContain('#2ca02c');
  });
});
