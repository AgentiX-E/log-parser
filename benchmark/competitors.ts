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
 * Systems with at least one published accuracy figure on Loghub-2.0.
 *
 * LILAC is the current open-source SOTA on the Loghub-2.0 macro average. Its
 * cost is genuinely unknown: the paper reports 279.7 LLM queries per dataset on
 * corpora of 3.6M messages, which bounds the query rate but not the tokens,
 * because the prompt carries few-shot demonstrations whose size varies per
 * dataset.
 */
export const REFERENCE_POINTS: readonly ReferencePoint[] = [
  {
    name: 'LILAC',
    kind: 'open-source',
    url: 'https://github.com/LogAIBox/LILAC',
    fta: 0.81,
    tokensPerThousandLines: null,
    note: 'FSE 2024; GA 92.7 / PA 84.2 / FTA 81.0; 279.7 queries per dataset',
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
  return `Closed-source cloud services (${names}) publish neither Loghub-2.0 accuracy nor tokens per line, so they are not plotted.`;
}
