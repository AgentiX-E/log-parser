/**
 * Evaluation-protocol parity: score our unchanged per-line predictions under the
 * template canonicalisation used by VarParser's official evaluator.
 *
 * Why this exists
 * ---------------
 * VarParser's published table (arXiv 2601.22676, WWW'26 — the strongest
 * training-free LLM parser on the shared 14-corpus denominator) was produced by
 * its own `varparser/eval.py`, which applies `process_template` from
 * `varparser/utils.py` to *both* the ground-truth and the parsed template column
 * before calling the official metrics. That canonicalisation:
 *
 *   1. rewrites any whitespace token containing `{label}` or `<*>` to a single
 *      `<*>`;
 *   2. collapses consecutive `<*>` tokens into one;
 *   3. drops punctuation-only tokens;
 *   4. strips leading/trailing `.` and `"`.
 *
 * The canonical TA-Eval-Rep implementation in this repository compares exact
 * template strings, without that step. Comparing a canonical number with a
 * canonicalised one is therefore not like-for-like: the same predictions score
 * differently under the two protocols. This module makes the gap measurable
 * instead of leaving it in prose: it evaluates our predictions under both
 * protocols with the same `computeTemplateMetrics` implementation, pairs the
 * canonicalised 14-corpus result against VarParser's published per-corpus rows,
 * and records the comparison.
 *
 * Zero tokens: reads the deterministic per-line export.
 *
 * Upstream source pinned at
 * `mianmaner/VarParser@8ef743b0d97c60034ae578f4e6562fb97b104b44`
 * (`varparser/utils.py::process_template` and `varparser/eval.py`).
 */

import { computeTemplateMetrics, type TemplateMetrics } from '@agentix-e/log-parser-core';

import type { CorpusPrediction } from './export-predictions.js';
import {
  VARPARSER_PER_CORPUS_2K,
  VARPARSER_PUBLISHED,
  VARPARSER_SOURCE_URL,
  type VarParserRow,
} from './varparser-ledger.js';

/** Pinned upstream revision this transcription was taken from. */
export const VARPARSER_PROTOCOL_COMMIT = '8ef743b0d97c60034ae578f4e6562fb97b104b44';

/** Upstream file holding `process_template`. */
export const VARPARSER_PROTOCOL_SOURCE_URL = `https://raw.githubusercontent.com/mianmaner/VarParser/${VARPARSER_PROTOCOL_COMMIT}/varparser/utils.py`;

/** Python's `string.punctuation`. */
const PUNCTUATION = /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g;

/** Remove every character Python's `string.punctuation` covers. */
function removePunctuation(text: string): string {
  return text.replace(PUNCTUATION, '');
}

/**
 * Exact transcription of VarParser's `process_template` (`varparser/utils.py`).
 *
 * Non-placeholder tokens keep their punctuation (`close,` stays `close,`);
 * placeholder-bearing tokens lose theirs when rewritten to `<*>`; consecutive
 * placeholders collapse; punctuation-only tokens are dropped; the result is
 * space-normalised and stripped of `.` and `"`.
 */
export function processTemplate(template: string): string {
  const tokens = template
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => (/\{\w+\}/.test(token) || token.includes('<*>') ? '<*>' : token));

  const corrected: string[] = [];
  for (const token of tokens) {
    if (token.includes('<*>')) {
      if (corrected.length === 0 || corrected[corrected.length - 1] !== '<*>') {
        corrected.push('<*>');
      }
    } else if (removePunctuation(token).length !== 0) {
      corrected.push(token);
    }
  }

  return corrected
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/^[." ]+/, '')
    .replace(/[." ]+$/, '');
}

/** Minimal published metric subset carried in the artefact. */
export interface ProtocolMetrics {
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

/** Score one corpus with the canonical or canonicalised protocol. */
export function scoreProtocolTemplates(
  oracle: readonly string[],
  parsed: readonly string[],
  canonicalise: boolean,
): TemplateMetrics {
  if (!canonicalise) return computeTemplateMetrics(oracle, parsed);
  return computeTemplateMetrics(oracle.map(processTemplate), parsed.map(processTemplate));
}

function macro(rows: readonly TemplateMetrics[], key: keyof ProtocolMetrics): number {
  if (rows.length === 0) throw new Error('cannot average an empty corpus set');
  return rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
}

function summarize(rows: readonly TemplateMetrics[]): ProtocolMetrics {
  return {
    ga: macro(rows, 'ga'),
    pa: macro(rows, 'pa'),
    fta: macro(rows, 'fta'),
  };
}

/** Verdict counts for one metric over the shared fourteen corpora. */
export interface VerdictCounts {
  readonly engine: number;
  readonly varparser: number;
  readonly ties: number;
}

/** One corpus row in both protocols, plus VarParser's published figures. */
export interface ProtocolCorpusRow {
  readonly dataset: string;
  readonly canonical: ProtocolMetrics;
  readonly protocol: ProtocolMetrics;
  readonly varparser: ProtocolMetrics;
}

/** Full protocol-parity comparison artefact. */
export interface VarParserProtocolReport {
  readonly provenance: {
    readonly varparserSource: string;
    readonly protocolSource: string;
    readonly commit: string;
    readonly scale: string;
  };
  readonly canonical14: ProtocolMetrics;
  readonly canonical16: ProtocolMetrics;
  readonly protocol14: ProtocolMetrics;
  readonly protocol16: ProtocolMetrics;
  readonly varparserPublished: ProtocolMetrics;
  readonly rows: readonly ProtocolCorpusRow[];
  readonly verdicts: {
    readonly ga: VerdictCounts;
    readonly pa: VerdictCounts;
    readonly fta: VerdictCounts;
  };
}

const TIE_EPSILON = 1e-9;

function countVerdicts(
  rows: readonly ProtocolCorpusRow[],
  key: keyof ProtocolMetrics,
): VerdictCounts {
  let engine = 0;
  let varparser = 0;
  let ties = 0;
  for (const row of rows) {
    const delta = row.protocol[key] - row.varparser[key];
    if (Math.abs(delta) < TIE_EPSILON) ties += 1;
    else if (delta > 0) engine += 1;
    else varparser += 1;
  }
  return { engine, varparser, ties };
}

function toMetrics(metrics: TemplateMetrics): ProtocolMetrics {
  return { ga: metrics.ga, pa: metrics.pa, fta: metrics.fta };
}

/**
 * Build the protocol-parity report from per-line predictions.
 *
 * Throws when a shared VarParser corpus is missing or when a prediction row is
 * misaligned — a partial comparison must fail instead of passing quietly.
 */
export function buildVarParserProtocolReport(
  corpora: readonly CorpusPrediction[],
  varparserRows: readonly VarParserRow[] = VARPARSER_PER_CORPUS_2K,
): VarParserProtocolReport {
  const byCorpus = new Map<string, CorpusPrediction>();
  for (const corpus of corpora) {
    if (byCorpus.has(corpus.dataset)) {
      throw new Error(`duplicate dataset ${corpus.dataset} in protocol report`);
    }
    if (
      corpus.lines.length !== corpus.oracle.length ||
      corpus.lines.length !== corpus.parsed.length
    ) {
      throw new Error(`${corpus.dataset}: oracle, parsed and lines must be aligned`);
    }
    byCorpus.set(corpus.dataset, corpus);
  }

  const sharedNames = new Set(varparserRows.map((row) => row.dataset));
  const scored: Array<{
    dataset: string;
    canonical: TemplateMetrics;
    protocol: TemplateMetrics;
  }> = [];
  for (const corpus of corpora) {
    scored.push({
      dataset: corpus.dataset,
      canonical: scoreProtocolTemplates(corpus.oracle, corpus.parsed, false),
      protocol: scoreProtocolTemplates(corpus.oracle, corpus.parsed, true),
    });
  }
  for (const varparser of varparserRows) {
    if (!byCorpus.has(varparser.dataset)) {
      throw new Error(`predictions are missing shared corpus ${varparser.dataset}`);
    }
  }

  const varparserByCorpus = new Map(varparserRows.map((row) => [row.dataset, row]));
  const rows: ProtocolCorpusRow[] = scored
    .filter((row) => sharedNames.has(row.dataset))
    .map((row) => {
      const published = varparserByCorpus.get(row.dataset)!;
      return {
        dataset: row.dataset,
        canonical: toMetrics(row.canonical),
        protocol: toMetrics(row.protocol),
        varparser: { ga: published.ga, pa: published.pa, fta: published.fta },
      };
    })
    .sort((a, b) => b.protocol.fta - b.varparser.fta - (a.protocol.fta - a.varparser.fta));

  const canonicalShared = scored.filter((row) => sharedNames.has(row.dataset));
  return {
    provenance: {
      varparserSource: VARPARSER_SOURCE_URL,
      protocolSource: VARPARSER_PROTOCOL_SOURCE_URL,
      commit: VARPARSER_PROTOCOL_COMMIT,
      scale: 'Loghub-2k corrected annotations; 16 corpora and the shared 14 corpora',
    },
    canonical14: summarize(canonicalShared.map((row) => row.canonical)),
    canonical16: summarize(scored.map((row) => row.canonical)),
    protocol14: summarize(canonicalShared.map((row) => row.protocol)),
    protocol16: summarize(scored.map((row) => row.protocol)),
    varparserPublished: {
      ga: VARPARSER_PUBLISHED.ga,
      pa: VARPARSER_PUBLISHED.pa,
      fta: VARPARSER_PUBLISHED.fta,
    },
    rows,
    verdicts: {
      ga: countVerdicts(rows, 'ga'),
      pa: countVerdicts(rows, 'pa'),
      fta: countVerdicts(rows, 'fta'),
    },
  };
}

const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const sign = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;

/**
 * Render the protocol-parity report. The first table's exact lines are what
 * `verify-numbers.ts` reconstructs from the artefact.
 */
export function renderVarParserProtocolMarkdown(report: VarParserProtocolReport): string {
  const lines: string[] = [
    '## Evaluation-protocol parity with VarParser',
    '',
    `Canonical TA-Eval-Rep compares exact template strings. VarParser's evaluator applies ` +
      `\`process_template\` to both oracle and parsed columns before scoring ` +
      `([source, commit ${VARPARSER_PROTOCOL_COMMIT.slice(0, 7)}](${VARPARSER_PROTOCOL_SOURCE_URL})). ` +
      'Both protocols are scored here with the same metric implementation on the same unchanged predictions.',
    '',
    '| Protocol | Corpora | GA | PA | FTA |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];
  const protocolRows: Array<[string, number, ProtocolMetrics]> = [
    ['Canonical TA-Eval-Rep (exact template strings)', 14, report.canonical14],
    ['Canonical TA-Eval-Rep (exact template strings)', 16, report.canonical16],
    [
      'VarParser-protocol canonicalisation (`process_template`, both columns)',
      14,
      report.protocol14,
    ],
    [
      'VarParser-protocol canonicalisation (`process_template`, both columns)',
      16,
      report.protocol16,
    ],
    ['VarParser Table 1 (published, 14 corpora)', 14, report.varparserPublished],
  ];
  for (const [name, corpora, metrics] of protocolRows) {
    lines.push(
      `| ${name} | ${corpora} | ${pct(metrics.ga)} | ${pct(metrics.pa)} | ${pct(metrics.fta)} |`,
    );
  }
  lines.push(
    '',
    '| Corpus | Protocol FTA | VarParser FTA | Δ FTA | Protocol PA | VarParser PA | Δ PA |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const row of report.rows) {
    lines.push(
      `| ${row.dataset} | ${pct(row.protocol.fta)} | ${pct(row.varparser.fta)} | ` +
        `${sign(row.protocol.fta - row.varparser.fta)} | ${pct(row.protocol.pa)} | ` +
        `${pct(row.varparser.pa)} | ${sign(row.protocol.pa - row.varparser.pa)} |`,
    );
  }
  lines.push(
    '',
    `Shared 14-corpus verdicts under the VarParser protocol — FTA: engine ${report.verdicts.fta.engine}, ` +
      `VarParser ${report.verdicts.fta.varparser}, ties ${report.verdicts.fta.ties}; PA: engine ` +
      `${report.verdicts.pa.engine}, VarParser ${report.verdicts.pa.varparser}, ties ` +
      `${report.verdicts.pa.ties}; GA: engine ${report.verdicts.ga.engine}, VarParser ` +
      `${report.verdicts.ga.varparser}, ties ${report.verdicts.ga.ties}.`,
    '',
  );
  return lines.join('\n');
}
