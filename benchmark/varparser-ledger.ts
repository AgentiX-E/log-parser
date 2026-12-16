/**
 * Per-corpus head-to-head ledger: our engine against the strongest training-free
 * published parser on the 14-corpus Loghub-2k denominator, VarParser (WWW'26).
 *
 * Why this exists. The 2026-12 direction audit (doc 78) measured the remaining
 * distance to SOTA as a per-template prize list on the 14-corpus denominator the
 * LLM-parser literature reports (Loghub-2.0 does not annotate Android or Windows).
 * That comparison existed only in prose. This module makes it an artefact derived
 * from `deterministic.json`, with the same two guards as the SCOPE ledger:
 *
 *  1. the transcribed per-corpus rows must recompute the paper's printed averages;
 *     a shifted column fails the test instead of reaching a document;
 *  2. pairing is strict: a corpus present in one table but not the other throws.
 *
 * One finding is recorded rather than smoothed over: VarParser's printed Average
 * row reports 82.6% FTA, while its fourteen printed per-corpus FTA cells average
 * 82.507% — a 0.09pp gap that one-decimal rounding (±0.05pp) cannot explain. The
 * guard pins the recomputed value and the gap, and the ledger reports the paired
 * macro delta (+0.43pp) beside the delta against the printed average (+0.34pp).
 * That is the paper's own thesis in miniature: reported averages are not always
 * reproducible from the rows that produced them.
 *
 * Comparability. FTA and PA are template/message-level and comparable at 2k; GA
 * is kept as data only, because the strict GA differs from several papers' GA.
 */

import { macroOf, type EngineDataset } from './head-to-head.js';

/** One corpus' published VarParser figure (arXiv 2601.22676, Table 1). */
export interface VarParserRow {
  readonly dataset: string;
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/** Primary record for the transcribed numbers. */
export const VARPARSER_SOURCE_URL = 'https://arxiv.org/abs/2601.22676';

/** The paper's printed Average row (GA 92.2 / PA 92.7 / FTA 82.6). */
export const VARPARSER_PUBLISHED = { ga: 0.922, pa: 0.927, fta: 0.826 } as const;

/**
 * Mean of the fourteen printed per-corpus FTA cells (1155.1 / 14 / 100).
 * Pinned so the transcription guard notices change; see {@link VARPARSER_PUBLISHED}.
 */
export const VARPARSER_FTA_ROW_MACRO = 1155.1 / 14 / 100;

/** Absolute tolerance for macro comparisons against printed averages. */
const MACRO_TOLERANCE = 5e-5;

/** VarParser logHub-2K per-corpus results, transcribed verbatim from Table 1. */
export const VARPARSER_PER_CORPUS_2K: readonly VarParserRow[] = [
  { dataset: 'Proxifier', ga: 1, pa: 1, fta: 1 },
  { dataset: 'Apache', ga: 1, pa: 0.999, fta: 0.897 },
  { dataset: 'OpenSSH', ga: 0.748, pa: 1, fta: 0.919 },
  { dataset: 'HDFS', ga: 1, pa: 1, fta: 0.978 },
  { dataset: 'OpenStack', ga: 1, pa: 1, fta: 0.958 },
  { dataset: 'HPC', ga: 0.87, pa: 0.997, fta: 0.832 },
  { dataset: 'Zookeeper', ga: 1, pa: 0.999, fta: 0.948 },
  { dataset: 'HealthApp', ga: 0.865, pa: 0.973, fta: 0.799 },
  { dataset: 'Hadoop', ga: 0.903, pa: 0.89, fta: 0.747 },
  { dataset: 'Spark', ga: 0.955, pa: 0.984, fta: 0.794 },
  { dataset: 'BGL', ga: 0.969, pa: 0.962, fta: 0.784 },
  { dataset: 'Linux', ga: 0.861, pa: 0.812, fta: 0.709 },
  { dataset: 'Mac', ga: 0.91, pa: 0.717, fta: 0.607 },
  { dataset: 'Thunderbird', ga: 0.82, pa: 0.645, fta: 0.579 },
];

/** What the transcription guard measured from the rows. */
export interface VarParserTranscription {
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
  /** Printed Average FTA minus the mean of the printed per-corpus FTA cells. */
  readonly ftaGap: number;
}

/**
 * Recompute the paper's averages from its own rows.
 *
 * PA matches the printed average; GA matches at one decimal (92.15 → 92.2); FTA
 * does not (82.507 vs 82.6), so the guard pins the measured mean and requires the
 * gap to stay outside one-decimal rounding — if a future transcription made the
 * rows average to 82.6, this throws and forces the discrepancy note to be revisited.
 */
export function verifyVarParserTranscription(
  rows: readonly VarParserRow[] = VARPARSER_PER_CORPUS_2K,
  published: {
    readonly ga: number;
    readonly pa: number;
    readonly fta: number;
  } = VARPARSER_PUBLISHED,
): VarParserTranscription {
  if (rows.length !== 14) {
    throw new Error(
      `VarParser transcription guard failed: expected 14 corpora, got ${rows.length}`,
    );
  }
  if (new Set(rows.map((r) => r.dataset)).size !== rows.length) {
    throw new Error('VarParser transcription guard failed: duplicate corpus row');
  }
  for (const r of rows) {
    for (const value of [r.ga, r.pa, r.fta]) {
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(
          `VarParser transcription guard failed: ${r.dataset} has out-of-range metric ${value}`,
        );
      }
    }
  }

  const ga = macroOf(rows, 'ga');
  const pa = macroOf(rows, 'pa');
  const fta = macroOf(rows, 'fta');

  if (Math.abs(pa - published.pa) > MACRO_TOLERANCE) {
    throw new Error(
      `VarParser transcription guard failed: recomputed PA ${pa.toFixed(4)} ` +
        `vs printed ${published.pa}`,
    );
  }
  if ((ga * 100).toFixed(1) !== (published.ga * 100).toFixed(1)) {
    throw new Error(
      `VarParser transcription guard failed: recomputed GA ${ga.toFixed(4)} ` +
        `does not round to printed ${published.ga}`,
    );
  }
  if (Math.abs(fta - VARPARSER_FTA_ROW_MACRO) > MACRO_TOLERANCE) {
    throw new Error(
      `VarParser transcription guard failed: recomputed FTA ${fta.toFixed(4)} ` +
        `vs pinned per-corpus mean ${VARPARSER_FTA_ROW_MACRO.toFixed(4)}`,
    );
  }
  const ftaGap = published.fta - fta;
  if (ftaGap <= 5e-4) {
    throw new Error(
      `VarParser transcription guard failed: the printed FTA average (${published.fta}) ` +
        `now matches the per-corpus rows (${fta.toFixed(4)}); revisit the discrepancy note`,
    );
  }
  return { ga, pa, fta, ftaGap };
}

/** One paired row with the signed engine-minus-VarParser deltas. */
export interface VarParserLedgerRow {
  readonly dataset: string;
  readonly engineFta: number;
  readonly varparserFta: number;
  readonly ftaDelta: number;
  readonly enginePa: number;
  readonly varparserPa: number;
  readonly paDelta: number;
  readonly verdict: 'engine' | 'varparser' | 'tie';
}

/** Full comparison, including tallies and paired macros. */
export interface VarParserLedger {
  readonly rows: readonly VarParserLedgerRow[];
  readonly engineWins: number;
  readonly varparserWins: number;
  readonly ties: number;
  readonly engineFtaMacro: number;
  readonly varparserFtaMacro: number;
  readonly macroDelta: number;
  readonly varparserPublishedFta: number;
  readonly publishedMacroDelta: number;
}

const TIE_EPSILON = 1e-9;

/**
 * Keep the engine rows on the 14-corpus denominator VarParser reports, in the
 * table's order. Throws if a shared corpus is missing, so a partial artefact
 * cannot look like a complete comparison.
 */
export function selectVarParserCorpora(
  engineRows: readonly EngineDataset[],
  varparserRows: readonly VarParserRow[] = VARPARSER_PER_CORPUS_2K,
): EngineDataset[] {
  const byCorpus = new Map(engineRows.map((row) => [row.dataset, row]));
  const selected: EngineDataset[] = [];
  for (const competitor of varparserRows) {
    const engine = byCorpus.get(competitor.dataset);
    if (engine === undefined) {
      throw new Error(`engine table is missing corpus ${competitor.dataset}`);
    }
    selected.push(engine);
  }
  return selected;
}

/**
 * Pair two corpus tables on FTA. Verdicts use a tiny epsilon so floating
 * round-off cannot be reported as a win. Throws on a corpus-set mismatch.
 */
export function compareToVarParser(
  engineRows: readonly EngineDataset[],
  varparserRows: readonly VarParserRow[] = VARPARSER_PER_CORPUS_2K,
): VarParserLedger {
  const varparserByCorpus = new Map(varparserRows.map((row) => [row.dataset, row]));
  const engineByCorpus = new Map(engineRows.map((row) => [row.dataset, row]));

  for (const name of varparserByCorpus.keys()) {
    if (!engineByCorpus.has(name)) {
      throw new Error(`engine table is missing corpus ${name}`);
    }
  }
  for (const name of engineByCorpus.keys()) {
    if (!varparserByCorpus.has(name)) {
      throw new Error(`VarParser table is missing corpus ${name}`);
    }
  }

  const rows: VarParserLedgerRow[] = varparserRows.map((competitor) => {
    const engine = engineByCorpus.get(competitor.dataset)!;
    const ftaDelta = engine.fta - competitor.fta;
    const paDelta = engine.pa - competitor.pa;
    const verdict: VarParserLedgerRow['verdict'] =
      Math.abs(ftaDelta) < TIE_EPSILON ? 'tie' : ftaDelta > 0 ? 'engine' : 'varparser';
    return {
      dataset: competitor.dataset,
      engineFta: engine.fta,
      varparserFta: competitor.fta,
      ftaDelta,
      enginePa: engine.pa,
      varparserPa: competitor.pa,
      paDelta,
      verdict,
    };
  });

  rows.sort((a, b) => b.ftaDelta - a.ftaDelta);

  const engineFtaMacro = macroOf(engineRows, 'fta');
  const varparserFtaMacro = macroOf(varparserRows, 'fta');
  return {
    rows,
    engineWins: rows.filter((r) => r.verdict === 'engine').length,
    varparserWins: rows.filter((r) => r.verdict === 'varparser').length,
    ties: rows.filter((r) => r.verdict === 'tie').length,
    engineFtaMacro,
    varparserFtaMacro,
    macroDelta: engineFtaMacro - varparserFtaMacro,
    varparserPublishedFta: VARPARSER_PUBLISHED.fta,
    publishedMacroDelta: engineFtaMacro - VARPARSER_PUBLISHED.fta,
  };
}

const pct = (v: number): string => `${(v * 100).toFixed(2)}%`;
const sign = (v: number): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}pp`;

/** Render the comparison as a Markdown table derived entirely from `result`. */
export function renderVarParserMarkdown(result: VarParserLedger): string {
  const lines: string[] = [
    '## Per-corpus head-to-head — engine vs VarParser (14 corpora, 2k, FTA)',
    '',
    `Source: [VarParser, arXiv 2601.22676](${VARPARSER_SOURCE_URL}), Table 1 per-corpus rows. ` +
      'FTA/PA are comparable at 2k; verdicts use FTA (the strict message-level metric).',
    '',
    '| Corpus | Engine FTA | VarParser FTA | Δ FTA | Engine PA | VarParser PA | Δ PA | Winner |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |',
  ];
  for (const r of result.rows) {
    lines.push(
      `| ${r.dataset} | ${pct(r.engineFta)} | ${pct(r.varparserFta)} | ${sign(r.ftaDelta)} | ` +
        `${pct(r.enginePa)} | ${pct(r.varparserPa)} | ${sign(r.paDelta)} | ${r.verdict} |`,
    );
  }
  lines.push(
    `| **Macro (paired rows)** | **${pct(result.engineFtaMacro)}** | **${pct(result.varparserFtaMacro)}** | ` +
      `**${sign(result.macroDelta)}** | — | — | — | — |`,
    '',
    `Tally: engine wins ${result.engineWins}, VarParser wins ${result.varparserWins}, ties ${result.ties}.`,
    `Printed Average row: ${pct(result.varparserPublishedFta)} FTA → engine vs printed average ` +
      `${sign(result.publishedMacroDelta)}. The paper's fourteen per-corpus FTA cells average ` +
      `${pct(result.varparserFtaMacro)}, ${(result.varparserPublishedFta * 100 - result.varparserFtaMacro * 100).toFixed(2)}pp below its printed average — ` +
      'larger than one-decimal rounding can explain, and recorded here rather than smoothed over.',
  );
  return lines.join('\n');
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Grouped-bar SVG: one engine bar and one VarParser bar per corpus on FTA, with
 * the signed delta annotated. Chinese market convention for a signed margin:
 * a lead is red (#d62728) and a deficit green (#2ca02c). The delta text is
 * always written, so color is never the only carrier of the sign.
 */
export function renderVarParserSvg(result: VarParserLedger): string {
  const width = 960;
  const left = 150;
  const right = 120;
  const top = 70;
  const rowH = 34;
  const barH = 11;
  const height = top + result.rows.length * rowH + 60;
  const plotW = width - left - right;

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
      `width="${width}" height="${height}" role="img" ` +
      `aria-label="Per-corpus template F1: engine versus VarParser">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${left}" y="30" font-family="system-ui, sans-serif" font-size="17" ` +
      `font-weight="600" fill="#212529">Per-corpus template F1 — engine vs VarParser (14 corpora, 2k)</text>`,
    `<text x="${left}" y="52" font-family="system-ui, sans-serif" font-size="12" fill="#495057">` +
      `Dark bar = engine · light bar = VarParser. Engine ${pct(result.engineFtaMacro)} vs VarParser ` +
      `${pct(result.varparserFtaMacro)} paired macro (${sign(result.macroDelta)}).</text>`,
    `<rect x="${width - right + 8}" y="18" width="14" height="10" fill="#343a40"/>`,
    `<text x="${width - right + 26}" y="27" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#343a40">engine</text>`,
    `<rect x="${width - right + 8}" y="34" width="14" height="10" fill="#adb5bd"/>`,
    `<text x="${width - right + 26}" y="43" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#495057">VarParser</text>`,
  ];

  for (const tick of [0, 0.25, 0.5, 0.75, 1]) {
    const x = left + plotW * tick;
    lines.push(
      `<line x1="${x.toFixed(1)}" y1="${top}" x2="${x.toFixed(1)}" ` +
        `y2="${top + result.rows.length * rowH}" stroke="#e9ecef" stroke-width="1"/>`,
      `<text x="${x.toFixed(1)}" y="${top + result.rows.length * rowH + 16}" ` +
        `text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" ` +
        `fill="#868e96">${(tick * 100).toFixed(0)}%</text>`,
    );
  }

  result.rows.forEach((row, i) => {
    const y = top + i * rowH;
    const engineW = plotW * row.engineFta;
    const competitorW = plotW * row.varparserFta;
    const label = esc(row.dataset);
    lines.push(
      `<text x="${left - 8}" y="${y + barH + 2}" text-anchor="end" ` +
        `font-family="system-ui, sans-serif" font-size="12" fill="#343a40">${label}</text>`,
      `<rect x="${left}" y="${y}" width="${engineW.toFixed(1)}" height="${barH}" fill="#343a40"/>`,
      `<rect x="${left}" y="${y + barH + 3}" width="${competitorW.toFixed(1)}" height="${barH}" ` +
        `fill="#adb5bd"/>`,
      `<text x="${left + plotW + 8}" y="${y + barH + 4}" font-family="system-ui, sans-serif" ` +
        `font-size="12" font-weight="600" ` +
        `fill="${row.verdict === 'engine' ? '#d62728' : row.verdict === 'varparser' ? '#2ca02c' : '#868e96'}">` +
        `${sign(row.ftaDelta)}</text>`,
    );
  });

  lines.push(
    `<text x="${left}" y="${height - 18}" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#868e96">Engine ${result.engineWins} wins · VarParser ${result.varparserWins} wins · ` +
      `${result.ties} ties · source: arXiv 2601.22676 Table 1</text>`,
    '</svg>',
  );
  return lines.join('\n');
}
