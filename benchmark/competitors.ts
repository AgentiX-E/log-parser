/**
 * Published reference points for the accuracy-versus-cost chart.
 *
 * Every entry carries a source URL, and every entry is either *published*
 * (a number from a paper or leaderboard) or *measured here*. There is no third
 * category: a plausible-looking estimate is worse than a gap, because it makes
 * a comparison look complete when it is not.
 *
 * Two fields are frequently unavailable, and both are left `null` rather than
 * guessed:
 *
 * - `tokensPerThousandLines` — research systems report LLM *queries*, commercial
 *   products report nothing. A query count is not a token count: it depends on
 *   prompt size, which the papers do not state per dataset.
 * - `fta` — commercial log SaaS products do not publish Loghub-2.0 numbers at
 *   all, so they cannot appear on a chart whose y axis is FTA. They are listed
 *   in `UNDISCLOSED_PRODUCTS` instead, and the footnote says so.
 */

import type { CostPoint } from '@agentix-e/log-parser-core';

/** A point that may lack a disclosed FTA, plus the note explaining the gap. */
export type ReferencePoint = Omit<CostPoint, 'fta'> & {
  /** Template F1 on Loghub-2.0, `null` when the source does not report it. */
  readonly fta: number | null;
};

/**
 * Systems with at least one published accuracy figure on the same corpora we score.
 *
 * Scale matters more than any other detail here. LILAC (FSE'24) reports on the
 * **Loghub-2k** files — 2,000 lines per corpus — and its baseline columns
 * reproduce Loghub-2.0's published 2k numbers row for row (Drain on Hadoop:
 * FGA 78.5 / PA 54.1 / FTA 38.4 in both). That is the same scale this harness
 * scores, so those numbers are comparable and the gap to them is real. The same
 * paper's full-dataset numbers (Drain FTA 28.0% on 14 corpora of 3.6M lines) are
 * *not* the reference for a 2k run and are not used here.
 *
 * Cost is `null` for every one of them: the papers report LLM *queries*, and a
 * query count is not a token count — it depends on prompt size, which they do not
 * state per dataset. Those points are drawn in the chart's "not disclosed" gutter
 * rather than assigned a plausible-looking x position.
 *
 * Source: LILAC, FSE 2024, Table "Average accuracy comparison"; the same 2k
 * figures are tabulated per parser in loghub-2.0's `RQ2/effectiveness_results.csv`.
 */
/**
 * First-party logHub-2K numbers for SCOPE, transcribed from the author's README
 * table (`https://github.com/Fan-Dongyi/scopeLog`, 16-corpus "Average" row).
 * Kept as data, not inlined, so the token conversion is testable and the source
 * of every figure is a single, reviewable place.
 */
export const SCOPE_LOGHUB2K = {
  fta: 0.7682,
  ga: 0.9901,
  pa: 0.9174,
  /** Author-reported average LLM tokens per 2,000-line corpus. */
  avgTokensPerCorpus: 24079.7,
  /** Lines per corpus in the LogHub-2K release. */
  linesPerCorpus: 2000,
} as const;

/** Convert an author-reported tokens-per-corpus figure to tokens per 1,000 lines. */
export function tokensPerThousandFromCorpus(
  tokensPerCorpus: number,
  linesPerCorpus: number,
): number {
  if (!(linesPerCorpus > 0)) throw new Error('linesPerCorpus must be positive');
  return (tokensPerCorpus / linesPerCorpus) * 1000;
}

export const REFERENCE_POINTS: readonly ReferencePoint[] = [
  {
    name: 'LILAC',
    kind: 'open-source',
    url: 'https://github.com/logpai/LILAC',
    fta: 0.81,
    ga: 0.927,
    pa: 0.842,
    tokensPerThousandLines: null,
    note: "FSE'24; 2k corpora, same scale as here; GA 92.7 / PA 84.2 / FTA 81.0; cost undisclosed",
  },
  {
    name: 'LogPPT',
    kind: 'open-source',
    // No maintained public repository; the paper is the citable artefact.
    url: 'https://arxiv.org/abs/2302.07435',
    fta: 0.478,
    ga: 0.612,
    pa: 0.736,
    tokensPerThousandLines: null,
    note: "ICSE'23; semantic, fine-tuned; GA 61.2 / PA 73.6 / FTA 47.8",
  },
  {
    name: 'UniParser',
    kind: 'open-source',
    url: 'https://arxiv.org/abs/2202.06569',
    fta: 0.317,
    ga: 0.716,
    pa: 0.73,
    tokensPerThousandLines: null,
    note: "WWW'22; NER-based, fine-tuned; GA 71.6 / PA 73.0 / FTA 31.7",
  },
  {
    name: 'Drain',
    kind: 'open-source',
    url: 'https://github.com/logpai/Drain3',
    fta: 0.282,
    ga: 0.843,
    pa: 0.468,
    tokensPerThousandLines: null,
    note: "ICSE'17; the algorithm drain-ts implements; GA 84.3 / PA 46.8 / FTA 28.2",
  },
  {
    name: 'AEL',
    kind: 'open-source',
    url: 'https://github.com/logpai/logparser',
    fta: 0.252,
    ga: 0.856,
    pa: 0.442,
    tokensPerThousandLines: null,
    note: "ICSE'08; GA 85.6 / PA 44.2 / FTA 25.2",
  },
  {
    // SCOPE is the first published reference in this set that reports its own
    // token consumption, so it is the only competitor that can be placed on the
    // measured cost axis instead of the "not disclosed" gutter. Its numbers are
    // the author's logHub-2K (2,000-line, 16-corpus) average, the same scale this
    // harness scores. Caveat carried in the note and in docs/evaluation.md: the
    // author's GA uses the looser loghub-2.0 evaluator definition, so its GA is
    // not directly comparable to this harness's strict GA; FTA and PA are.
    name: 'SCOPE',
    kind: 'open-source',
    url: 'https://github.com/Fan-Dongyi/scopeLog',
    fta: SCOPE_LOGHUB2K.fta,
    ga: SCOPE_LOGHUB2K.ga,
    pa: SCOPE_LOGHUB2K.pa,
    tokensPerThousandLines: tokensPerThousandFromCorpus(
      SCOPE_LOGHUB2K.avgTokensPerCorpus,
      SCOPE_LOGHUB2K.linesPerCorpus,
    ),
    note:
      '2026, tree-based self-correcting + selective LLM fallback, open source; ' +
      'author README logHub-2K 16-corpus average: GA 99.01 (loose loghub-2.0 definition, not comparable to our strict GA) / ' +
      'PA 91.74 / FTA 76.82; 24,079.7 tokens per 2,000-line corpus (~12,040 tok/1k)',
  },
];

/**
 * Products whose Loghub-2.0 accuracy is not published.
 *
 * Kept as data rather than prose so the footnote in the chart is generated from
 * the same list the report renders, instead of being retyped in two places.
 */
export const UNDISCLOSED_PRODUCTS: readonly { readonly name: string; readonly url: string }[] = [
  { name: 'Splunk', url: 'https://www.splunk.com/' },
  { name: 'Datadog', url: 'https://www.datadoghq.com/' },
  { name: 'Elastic', url: 'https://www.elastic.co/' },
  { name: 'New Relic', url: 'https://newrelic.com/' },
];

/** Footnote text for the chart, derived from `UNDISCLOSED_PRODUCTS`. */
export function undisclosedFootnote(): string {
  const names = UNDISCLOSED_PRODUCTS.map((product) => product.name).join(', ');
  return (
    `Closed-source cloud services (${names}) publish neither Loghub-2.0 accuracy nor tokens per line, so they are not plotted. ` +
    'Published points are 14-corpus macros from the Loghub-2k release; ours are 16-corpus macros that add Android and ' +
    'Windows, which Loghub-2.0 does not annotate and which use the original Loghub labels.'
  );
}
