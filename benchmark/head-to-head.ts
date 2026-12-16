/**
 * Per-corpus head-to-head ledger: our engine against the closest training-free
 * published parser (SCOPE, ICPC 2026) on the same 16-corpus, 2,000-line scale.
 *
 * Why this exists. The accuracy-versus-cost chart carries a single 16-corpus
 * macro per competitor. A macro hides where a parser actually wins and loses:
 * on 2026-12-16 a naive hand comparison (GA column mistaken for FTA) produced
 * a plausible-looking "0 wins" that was wrong. Two guards make that class of
 * error impossible to publish:
 *
 *  1. the per-corpus rows must recompute SCOPE's published macros (0.7682 FTA,
 *     0.9174 PA) — a shifted column fails the test;
 *  2. pairing is strict: a corpus present in one table but not the other throws,
 *     so a partial table cannot look complete.
 *
 * Comparability. FTA and PA are message-/template-level and comparable at 2k.
 * GA is NOT: SCOPE's author uses the looser loghub-2.0 evaluator, so GA is kept
 * in the data with a caveat but never used to decide a head-to-head verdict.
 * SCOPE's logHub-2K table is the corrected ground truth; our run adds the
 * original-label Android and Windows corpora that loghub-2.0 does not annotate.
 */

/** A single corpus' published SCOPE figure (author README, logHub-2K). */
export interface ScopeRow {
  readonly dataset: string;
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/** A single corpus' measured engine figure from our deterministic artefact. */
export interface EngineDataset {
  readonly dataset: string;
  readonly fta: number;
  readonly pa: number;
  readonly ga: number;
}

/** One paired row with the signed engine-minus-scope deltas. */
export interface HeadToHeadRow {
  readonly dataset: string;
  readonly engineFta: number;
  readonly scopeFta: number;
  readonly ftaDelta: number;
  readonly enginePa: number;
  readonly scopePa: number;
  readonly paDelta: number;
  readonly verdict: 'engine' | 'scope' | 'tie';
}

/** Full comparison, including tallies and paired macros. */
export interface HeadToHeadResult {
  readonly rows: readonly HeadToHeadRow[];
  readonly engineWins: number;
  readonly scopeWins: number;
  readonly ties: number;
  readonly engineFtaMacro: number;
  readonly scopeFtaMacro: number;
  readonly macroDelta: number;
}

export const SCOPE_SOURCE_URL = 'https://github.com/Fan-Dongyi/scopeLog#result';

/** The author's published "Average" row, transcribed as the guard target. */
export const SCOPE_MACRO_PUBLISHED = { fta: 0.7682, pa: 0.9174 } as const;

/**
 * SCOPE logHub-2K (corrected) per-corpus results, transcribed verbatim from the
 * author's README table. Columns are GA / PA / FGA / FTA; FGA is not needed for
 * a head-to-head and is intentionally omitted. Kept as data so the macros are
 * recomputed and checked, never retyped into a document.
 */
export const SCOPE_PER_CORPUS_2K: readonly ScopeRow[] = [
  { dataset: 'Proxifier', ga: 1, pa: 1, fta: 1 },
  { dataset: 'Apache', ga: 1, pa: 1, fta: 1 },
  { dataset: 'OpenSSH', ga: 0.9985, pa: 0.995, fta: 0.7547 },
  { dataset: 'HDFS', ga: 1, pa: 1, fta: 1 },
  { dataset: 'OpenStack', ga: 1, pa: 0.939, fta: 0.7907 },
  { dataset: 'HPC', ga: 0.99, pa: 0.991, fta: 0.7742 },
  { dataset: 'Zookeeper', ga: 0.9945, pa: 0.974, fta: 0.8598 },
  { dataset: 'HealthApp', ga: 1, pa: 0.8645, fta: 0.76 },
  { dataset: 'Hadoop', ga: 0.9935, pa: 0.8955, fta: 0.7598 },
  { dataset: 'Spark', ga: 0.997, pa: 0.994, fta: 0.7647 },
  { dataset: 'BGL', ga: 0.9935, pa: 0.9475, fta: 0.6807 },
  { dataset: 'Linux', ga: 0.997, pa: 0.98, fta: 0.7446 },
  { dataset: 'Mac', ga: 0.9635, pa: 0.6585, fta: 0.5552 },
  { dataset: 'Thunderbird', ga: 0.9585, pa: 0.7785, fta: 0.5527 },
  { dataset: 'Windows', ga: 0.996, pa: 0.978, fta: 0.6355 },
  { dataset: 'Android', ga: 0.9595, pa: 0.683, fta: 0.6584 },
];

/** Arithmetic mean of one metric over a set of rows. */
export function macroOf(
  rows: readonly { readonly [K in 'ga' | 'pa' | 'fta']: number }[],
  metric: 'ga' | 'pa' | 'fta',
): number {
  if (rows.length === 0) throw new Error('cannot take a macro of zero rows');
  return rows.reduce((sum, row) => sum + row[metric], 0) / rows.length;
}

const TIE_EPSILON = 1e-9;

/**
 * Pair two corpus tables on FTA. Verdicts use a tiny epsilon so a floating
 * round-off cannot be reported as a win. Throws on a corpus-set mismatch
 * rather than silently dropping a row.
 */
export function headToHead(
  engineRows: readonly EngineDataset[],
  scopeRows: readonly ScopeRow[],
): HeadToHeadResult {
  const scopeByCorpus = new Map(scopeRows.map((row) => [row.dataset, row]));
  const engineByCorpus = new Map(engineRows.map((row) => [row.dataset, row]));

  for (const name of scopeByCorpus.keys()) {
    if (!engineByCorpus.has(name)) {
      throw new Error(`engine table is missing corpus ${name}`);
    }
  }
  for (const name of engineByCorpus.keys()) {
    if (!scopeByCorpus.has(name)) {
      throw new Error(`SCOPE table is missing corpus ${name}`);
    }
  }

  const rows: HeadToHeadRow[] = scopeRows.map((scope) => {
    const engine = engineByCorpus.get(scope.dataset)!;
    const ftaDelta = engine.fta - scope.fta;
    const paDelta = engine.pa - scope.pa;
    const verdict: HeadToHeadRow['verdict'] =
      Math.abs(ftaDelta) < TIE_EPSILON ? 'tie' : ftaDelta > 0 ? 'engine' : 'scope';
    return {
      dataset: scope.dataset,
      engineFta: engine.fta,
      scopeFta: scope.fta,
      ftaDelta,
      enginePa: engine.pa,
      scopePa: scope.pa,
      paDelta,
      verdict,
    };
  });

  rows.sort((a, b) => b.ftaDelta - a.ftaDelta);

  const engineFtaMacro = macroOf(engineRows, 'fta');
  const scopeFtaMacro = macroOf(scopeRows, 'fta');
  return {
    rows,
    engineWins: rows.filter((r) => r.verdict === 'engine').length,
    scopeWins: rows.filter((r) => r.verdict === 'scope').length,
    ties: rows.filter((r) => r.verdict === 'tie').length,
    engineFtaMacro,
    scopeFtaMacro,
    macroDelta: engineFtaMacro - scopeFtaMacro,
  };
}

const pct = (v: number): string => `${(v * 100).toFixed(2)}%`;
const sign = (v: number): string => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}pp`;

/** Render the comparison as a Markdown table derived entirely from `result`. */
export function renderHeadToHeadMarkdown(result: HeadToHeadResult): string {
  const lines: string[] = [
    '## Per-corpus head-to-head — engine vs SCOPE (2k, FTA)',
    '',
    `Source: [SCOPE author README](${SCOPE_SOURCE_URL}), logHub-2K corrected table. ` +
      'FTA/PA are comparable at 2k; SCOPE GA uses a looser evaluator and is not used for verdicts.',
    '',
    '| Corpus | Engine FTA | SCOPE FTA | Δ FTA | Engine PA | SCOPE PA | Δ PA | Winner |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |',
  ];
  for (const r of result.rows) {
    lines.push(
      `| ${r.dataset} | ${pct(r.engineFta)} | ${pct(r.scopeFta)} | ${sign(r.ftaDelta)} | ` +
        `${pct(r.enginePa)} | ${pct(r.scopePa)} | ${sign(r.paDelta)} | ${r.verdict} |`,
    );
  }
  lines.push(
    `| **Macro** | **${pct(result.engineFtaMacro)}** | **${pct(result.scopeFtaMacro)}** | ` +
      `**${sign(result.macroDelta)}** | — | — | — | — |`,
    '',
    `Tally: engine wins ${result.engineWins}, SCOPE wins ${result.scopeWins}, ties ${result.ties}.`,
  );
  return lines.join('\n');
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Grouped-bar SVG: one engine bar and one SCOPE bar per corpus on FTA, with
 * the signed delta annotated. Chinese market convention for a signed margin:
 * a lead is red (#d62728) and a deficit green (#2ca02c). The delta text is
 * always written, so color is never the only carrier of the sign.
 */
export function renderHeadToHeadSvg(result: HeadToHeadResult): string {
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
      `aria-label="Per-corpus template F1: engine versus SCOPE">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="${left}" y="30" font-family="system-ui, sans-serif" font-size="17" ` +
      `font-weight="600" fill="#212529">Per-corpus template F1 — engine vs SCOPE (2k, corrected)</text>`,
    `<text x="${left}" y="52" font-family="system-ui, sans-serif" font-size="12" fill="#495057">` +
      `Dark bar = engine · light bar = SCOPE. Engine ${pct(result.engineFtaMacro)} vs SCOPE ` +
      `${pct(result.scopeFtaMacro)} macro (${sign(result.macroDelta)}).</text>`,
    // Explicit legend: color must never be the only carrier of which series is which.
    `<rect x="${width - right + 8}" y="18" width="14" height="10" fill="#343a40"/>`,
    `<text x="${width - right + 26}" y="27" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#343a40">engine</text>`,
    `<rect x="${width - right + 8}" y="34" width="14" height="10" fill="#adb5bd"/>`,
    `<text x="${width - right + 26}" y="43" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#495057">SCOPE</text>`,
  ];

  // 0/25/50/75/100% gridlines.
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
    const scopeW = plotW * row.scopeFta;
    const label = esc(row.dataset);
    lines.push(
      `<text x="${left - 8}" y="${y + barH + 2}" text-anchor="end" ` +
        `font-family="system-ui, sans-serif" font-size="12" fill="#343a40">${label}</text>`,
      // Engine bar (solid slate).
      `<rect x="${left}" y="${y}" width="${engineW.toFixed(1)}" height="${barH}" fill="#343a40"/>`,
      // SCOPE bar (hatched outline just below, lighter).
      `<rect x="${left}" y="${y + barH + 3}" width="${scopeW.toFixed(1)}" height="${barH}" ` +
        `fill="#adb5bd"/>`,
      // Signed delta with market-convention color.
      `<text x="${left + plotW + 8}" y="${y + barH + 4}" font-family="system-ui, sans-serif" ` +
        `font-size="12" font-weight="600" ` +
        `fill="${row.verdict === 'engine' ? '#d62728' : row.verdict === 'scope' ? '#2ca02c' : '#868e96'}">` +
        `${sign(row.ftaDelta)}</text>`,
    );
  });

  lines.push(
    `<text x="${left}" y="${height - 18}" font-family="system-ui, sans-serif" font-size="11" ` +
      `fill="#868e96">Engine ${result.engineWins} wins · SCOPE ${result.scopeWins} wins · ` +
      `${result.ties} ties · source: Fan-Dongyi/scopeLog README</text>`,
    '</svg>',
  );
  return lines.join('\n');
}
