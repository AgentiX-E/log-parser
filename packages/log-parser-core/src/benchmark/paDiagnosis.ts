/**
 * Parsing-accuracy error taxonomy.
 *
 * GA answers "are the groups right"; PA answers "is the template string right".
 * The project's remaining gap to SOTA is concentrated in PA, so the useful
 * question is not *how much* is lost but *which mistake* loses it. This module
 * turns a parse run into that attribution.
 *
 * It never scores anything of its own: {@link diagnoseCorpus} takes the PA from
 * `computeTemplateMetrics`, exactly like the harness, and only *explains* the
 * lines that lost it. An explanation layer that computes its own accuracy is how
 * the project previously published a 1.4pp measurement error.
 *
 * Kinds, first divergence on a line decides its label:
 *
 * | Kind         | Meaning                                                       |
 * |--------------|---------------------------------------------------------------|
 * | `shape`      | token counts differ — punctuation split/merge, or a word lost  |
 * | `over-mask`  | we masked a token the oracle keeps as a literal                |
 * | `under-mask` | we kept a literal where the oracle masks                      |
 * | `literal`    | aligned, both literal, different word                          |
 *
 * The distinction is actionable, not cosmetic: `over-mask` collapses two events
 * into one template (grouping loss), `under-mask` splits one event into two
 * (recall loss), and `shape` is a tokenisation defect that no threshold can fix.
 */

import { computeTemplateMetrics, type TemplateMetrics } from '../evaluation/templateMetrics.js';

/** Why one line lost PA. */
export type DivergenceKind = 'shape' | 'over-mask' | 'under-mask' | 'literal';

/** Every kind, in the order reports present them. */
export const DIVERGENCE_KINDS: readonly DivergenceKind[] = [
  'shape',
  'over-mask',
  'under-mask',
  'literal',
];

/** One explained template pair, aggregated over the lines that carry it. */
export interface ExplainedPair {
  /** Dominant divergence for this pair. */
  readonly kind: DivergenceKind;
  /** Oracle template string. */
  readonly oracle: string;
  /** Template the parser produced. */
  readonly parsed: string;
  /** Number of lines carrying this exact pair. */
  readonly lines: number;
  /** First differing token position, for reading the pair without a full diff. */
  readonly at: number;
}

/** Diagnosis for one corpus. */
export interface CorpusDiagnosis {
  /** Corpus name. */
  readonly dataset: string;
  /** Number of scored lines. */
  readonly lines: number;
  /** PA as reported by `computeTemplateMetrics`. */
  readonly pa: number;
  /** Lines where the parsed template differs from the oracle. */
  readonly wrongLines: number;
  /** Wrong lines per kind. */
  readonly kinds: Readonly<Record<DivergenceKind, number>>;
  /** Most frequent pairs, descending. */
  readonly top: readonly ExplainedPair[];
}

/** Diagnosis for a whole run. */
export interface DiagnosisReport {
  /** System label the templates came from. */
  readonly system: string;
  /** Per-corpus diagnoses, in input order. */
  readonly corpora: readonly CorpusDiagnosis[];
  /** Wrong lines per kind, summed over corpora. */
  readonly kinds: Readonly<Record<DivergenceKind, number>>;
}

/** Split a template into tokens exactly as the score compares them. */
export function tokenizeForDiff(template: string): string[] {
  return template
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * Label a single wrong line.
 *
 * A length difference is reported first: when the templates do not have the same
 * number of tokens, position-wise pairs are not comparable, and calling one of
 * them "over-mask" would describe a symptom of the split rather than the split.
 * Equal-length templates are compared position by position, which is exact for
 * that case — no alignment heuristic is needed or wanted.
 */
export function classifyDivergence(
  parsed: string,
  oracle: string,
): { readonly kind: DivergenceKind; readonly at: number } {
  const produced = tokenizeForDiff(parsed);
  const expected = tokenizeForDiff(oracle);
  if (produced.length !== expected.length) return { kind: 'shape', at: 0 };

  const overMask = produced.findIndex(
    (token, index) => token === '<*>' && expected[index] !== '<*>',
  );
  const underMask = produced.findIndex(
    (token, index) => token !== '<*>' && expected[index] === '<*>',
  );

  if (overMask >= 0 && underMask >= 0) {
    // Both directions present: the earlier one is what a reader would fix first.
    return overMask <= underMask
      ? { kind: 'over-mask', at: overMask }
      : { kind: 'under-mask', at: underMask };
  }
  if (overMask >= 0) return { kind: 'over-mask', at: overMask };
  if (underMask >= 0) return { kind: 'under-mask', at: underMask };

  const literal = produced.findIndex((token, index) => token !== expected[index]);
  return { kind: 'literal', at: literal >= 0 ? literal : 0 };
}

/** Zeroed counters for every kind. */
export function emptyKindCounts(): Record<DivergenceKind, number> {
  return { shape: 0, 'over-mask': 0, 'under-mask': 0, literal: 0 };
}

/**
 * Attribute one corpus's PA loss to its causes.
 *
 * @param name - Corpus name, carried into the report.
 * @param oracle - Oracle template per line.
 * @param parsed - Parsed template per line, aligned with `oracle`.
 * @param topN - How many pairs to keep.
 */
export function diagnoseCorpus(
  name: string,
  oracle: readonly string[],
  parsed: readonly string[],
  topN = 5,
): CorpusDiagnosis {
  // The score comes from the single source of truth; the loop below only explains.
  const metrics: TemplateMetrics = computeTemplateMetrics(oracle, parsed);
  const kinds = emptyKindCounts();
  const pairs = new Map<string, ExplainedPair>();
  let wrongLines = 0;

  for (let index = 0; index < parsed.length; index++) {
    const produced = parsed[index]!;
    const expected = oracle[index]!;
    if (produced === expected) continue;

    wrongLines++;
    const { kind, at } = classifyDivergence(produced, expected);
    kinds[kind]++;

    const key = `${kind}\u0000${expected}\u0000${produced}`;
    const existing = pairs.get(key);
    pairs.set(
      key,
      existing
        ? { ...existing, lines: existing.lines + 1 }
        : { kind, oracle: expected, parsed: produced, lines: 1, at },
    );
  }

  const top = [...pairs.values()].sort((a, b) => b.lines - a.lines).slice(0, topN);
  return { dataset: name, lines: metrics.totalLines, pa: metrics.pa, wrongLines, kinds, top };
}

/** Sum per-corpus kind counts. */
export function sumKinds(
  corpora: readonly CorpusDiagnosis[],
): Readonly<Record<DivergenceKind, number>> {
  const total = emptyKindCounts();
  for (const corpus of corpora) {
    for (const kind of DIVERGENCE_KINDS) total[kind] += corpus.kinds[kind];
  }
  return total;
}

/** The kind that loses the most PA, and its share of the wrong lines. */
export function dominantKind(kinds: Readonly<Record<DivergenceKind, number>>): {
  readonly kind: DivergenceKind;
  readonly share: number;
} {
  const total = DIVERGENCE_KINDS.reduce((sum, kind) => sum + kinds[kind], 0);
  const kind = DIVERGENCE_KINDS.reduce((best, candidate) =>
    kinds[candidate] > kinds[best] ? candidate : best,
  );
  return { kind, share: total === 0 ? 0 : kinds[kind] / total };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** What the dominant kind implies for the next change. */
const NEXT_MOVE: Readonly<Record<DivergenceKind, string>> = {
  shape:
    'Template tokenisation differs, so the fix is in the masking/segmentation layer, not in the grouping thresholds.',
  'over-mask':
    'We mask tokens the oracle keeps, which both loses PA directly and merges events that should stay apart.',
  'under-mask':
    'We keep literals the oracle masks, which splits one event into several — the grouping-side loss.',
  literal: 'Aligned literals differ, so a normalisation step rewrote a word the oracle preserved.',
};

/** Render a diagnosis as Markdown. */
export function renderDiagnosisMarkdown(report: DiagnosisReport): string {
  const lines: string[] = [];
  lines.push(`# Parsing-accuracy error taxonomy — ${report.system}`, '');
  lines.push(
    'PA loss attributed to its cause. `shape`: the templates do not have the same number of tokens.',
    '`over-mask`: a token the oracle keeps as a literal was masked. `under-mask`: the opposite.',
    '`literal`: an aligned pair of different literal words.',
    '',
  );

  lines.push('## Where the PA loss comes from', '');
  lines.push('| Dataset | Lines | PA | Wrong lines | shape | over-mask | under-mask | literal |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const corpus of report.corpora) {
    lines.push(
      `| ${corpus.dataset} | ${corpus.lines} | ${percent(corpus.pa)} | ${corpus.wrongLines} | ` +
        `${corpus.kinds.shape} | ${corpus.kinds['over-mask']} | ${corpus.kinds['under-mask']} | ${corpus.kinds.literal} |`,
    );
  }
  const totalLines = report.corpora.reduce((sum, corpus) => sum + corpus.lines, 0);
  const totalWrong = report.corpora.reduce((sum, corpus) => sum + corpus.wrongLines, 0);
  lines.push(
    `| **All** | ${totalLines} | — | ${totalWrong} | ${report.kinds.shape} | ` +
      `${report.kinds['over-mask']} | ${report.kinds['under-mask']} | ${report.kinds.literal} |`,
    '',
  );

  for (const corpus of report.corpora) {
    if (corpus.top.length === 0) continue;
    lines.push(`## ${corpus.dataset} — worst ${corpus.top.length} pairs`, '');
    lines.push('| Lines | Kind | At | Oracle | Parsed |');
    lines.push('|---|---|---|---|---|');
    for (const pair of corpus.top) {
      lines.push(
        `| ${pair.lines} | ${pair.kind} | ${pair.at} | \`${pair.oracle}\` | \`${pair.parsed}\` |`,
      );
    }
    lines.push('');
  }

  const { kind, share } = dominantKind(report.kinds);
  lines.push('## Reading', '');
  lines.push(
    `The dominant cause is **${kind}** (${percent(share)} of ${totalWrong} wrong lines). ${NEXT_MOVE[kind]}`,
    '',
  );
  return lines.join('\n');
}
