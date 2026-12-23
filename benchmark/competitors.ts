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
  /**
   * Number of corpora the published figure is a macro over, when the source
   * states it. Kept as data so the chart footnote cannot contradict a row:
   * the footnote used to hardcode "14-corpus" while SCOPE is a 16-corpus macro.
   */
  readonly corpora?: number;
};

/**
 * Render the distinct corpus counts of a set of reference points as prose.
 *
 * The chart footnote calls this instead of naming a count itself, so adding a
 * point on a different scale updates the footnote with the data (a change the
 * byte-compared chart asset then catches) rather than silently going stale.
 */
export function joinCorpusCounts(points: readonly { readonly corpora?: number }[]): string {
  const counts = [
    ...new Set(points.map((p) => p.corpora).filter((n): n is number => n !== undefined)),
  ].sort((a, b) => a - b);
  if (counts.length === 0) return '';
  if (counts.length === 1) return `${counts[0]}-corpus`;
  if (counts.length === 2) return `${counts[0]}- and ${counts[1]}-corpus`;
  return `${counts.slice(0, -1).join(', ')}, and ${counts[counts.length - 1]}-corpus`;
}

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
    name: 'VarParser',
    kind: 'open-source',
    url: 'https://arxiv.org/abs/2601.22676',
    fta: 0.8251,
    ga: 0.922,
    pa: 0.927,
    corpora: 14,
    tokensPerThousandLines: null,
    note:
      "WWW'26; training-free variable-centric LLM parser; 14-corpus per-corpus FTA average 82.51 " +
      '(printed Average row 82.6) / PA 92.7 / GA 92.2; token cost not disclosed per line',
  },
  {
    name: 'LILAC',
    kind: 'open-source',
    url: 'https://github.com/logpai/LILAC',
    fta: 0.81,
    ga: 0.927,
    pa: 0.842,
    corpora: 14,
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
    corpora: 14,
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
    corpora: 14,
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
    corpora: 14,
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
    corpora: 14,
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
    corpora: 16,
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

/** Footnote text for the chart, derived from `UNDISCLOSED_PRODUCTS` and `REFERENCE_POINTS`. */
export function undisclosedFootnote(): string {
  const names = UNDISCLOSED_PRODUCTS.map((product) => product.name).join(', ');
  const scales = joinCorpusCounts(REFERENCE_POINTS);
  return (
    `Closed-source cloud services (${names}) publish neither Loghub-2.0 accuracy nor tokens per line, so they are not plotted. ` +
    `Published points are ${scales} macros from the Loghub-2k release; ours are 16-corpus macros that add Android and ` +
    'Windows, which Loghub-2.0 does not annotate and which use the original Loghub labels.'
  );
}

/**
 * Current per-dataset leaders from the SOTA2/WizWand 2026-03 leaderboard that
 * cannot be placed on our 2,000-line accuracy-versus-cost chart.
 *
 * They belong in a separate ledger, not on the plotted axis, because their
 * numbers are not the same measurement as ours: LUNAR's headline figures are
 * full-dataset macros (3.6M lines/corpus) with a different token accounting,
 * and LogBatcher's paper reports GA/MLA/ED rather than the strict PA/FTA the
 * chart's y axis carries. Plotting either as if comparable would be the exact
 * "plausible-looking estimate" this module refuses. The aggregate is recorded
 * with a primary source so it is a baseline, not a memory.
 */
export interface SotaLeader {
  readonly name: string;
  /** Primary paper or code release, not only the third-party aggregate. */
  readonly primaryUrl: string;
  /** The leaderboard the "leader" claim comes from. */
  readonly leaderboardUrl: string;
  /** Always false for this set: see the type comment. */
  readonly comparableToOur2k: false;
  /**
   * Whether reproducing this parser needs training or fine-tuning a model.
   * This is the replication-target boundary: only training-free parsers are
   * candidates to learn from and reimplement (the project deliberately does
   * not train or fine-tune). Kept as data so the boundary is testable rather
   * than a line of prose that can silently drift.
   */
  readonly trainingRequired: boolean;
  /** The scale/metric mismatch, stated rather than hidden. */
  readonly note: string;
}

/** Scale anchors so a reader knows what our macro and the leaderboard each average over. */
export const LEADERSHIP_SCALE = {
  /** This harness: 16 corpora, 2,000 lines each, 32,000 lines total. */
  ours: '16 corpora x 2,000 lines (32,000 lines), Loghub-2.0 corrected + original Android/Windows labels',
  /** The third-party aggregate these leaders come from. */
  leaderboard: 'SOTA2 / WizWand Loghub-2.0 leaderboard, 2026-03',
} as const;

export const SOTA_LEADERS: readonly SotaLeader[] = [
  {
    name: 'LUNAR',
    primaryUrl: 'https://github.com/Jun-jie-Huang/LUNAR',
    leaderboardUrl: 'https://www.sota2.com/research/sota/log-parsing-on-apache-loghub-2-0',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      "FSE'25 unsupervised LLM parser (LCU comparative reasoning). Paper: full-dataset macros over 14 corpora " +
      '(3.6M lines each), average FTA 81.6 / GA 93.3, 131.7K input + 13.9K output tokens and $0.086 per dataset; ' +
      'the SOTA2 2k board instead lists it as the Apache PA leader (99.9). Different scale and token accounting ' +
      'from our 2k run, so it is a baseline, not a plotted point.',
  },
  {
    name: 'LogBatcher',
    primaryUrl: 'https://arxiv.org/abs/2406.06156',
    leaderboardUrl: 'https://www.wizwand.com/sota/log-parsing-on-thunderbird-loghub-2-0',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      "ASE'24 demonstration-free batch LLM parser. Paper: 16 datasets, GA 97.2 / MLA 89.5, 173 tokens per " +
      'invocation (26.4% below DivLog, 44.0% below LILAC); it reports GA/MLA/ED, not the strict PA/FTA on our y axis. ' +
      'SOTA2 lists it as the Thunderbird GA leader (98.5) and OpenStack FTA leader (95.3). Third-party aggregate ' +
      'plus a different metric definition, so it is a baseline, not a plotted point.',
  },
  {
    name: 'SemanticLog',
    primaryUrl: 'https://ieeexplore.ieee.org/document/11216353/',
    leaderboardUrl: 'https://ieeexplore.ieee.org/document/11216353/',
    comparableToOur2k: false,
    trainingRequired: true,
    note:
      "TSE'26 semantic parser (Fudan/Alibaba/Tongji). Fine-tunes LLaMA2-7B: removes the causal mask and recasts " +
      'parsing as token classification, with multi-head cross-attention sub-word perception and a prefix-tree cache. ' +
      'On LogHub-2.0 it reports GA 93.3 / PA 93.6 / FTA 84.4 / SPA 83.2; the current engine reads FTA 99.16 on the ' +
      '16-corpus 2k macro and 99.08 on the shared 14, about +14.8pp / +14.7pp ahead of this reference. It still needs ' +
      'supervised fine-tuning with closed weights and a different semantic-annotation metric, so it remains a ' +
      'SOTA reference, not a training-free replication target and not a plotted point.',
  },
  {
    name: 'LibreLog',
    primaryUrl: 'https://dl.acm.org/doi/10.1145/3796239',
    leaderboardUrl: 'https://dl.acm.org/doi/10.1145/3796239',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      "TOSEM'26 unsupervised LLM parser using open-weight LLaMA3-8B with fixed-depth grouping, similarity RAG, " +
      'self-reflection and a template memory (RQ6: a larger reflection model lifts PA 85.4 → 86.3 and FTA 65.1 → 68.3). ' +
      'Its headline numbers are full-scale LogHub-2.0 macros (GA 87.2 / PA 85.4 / FGA 82.3 / FTA 65.1), not the 2,000-line ' +
      'slices this harness scores, and token cost is reported only as wall-clock runtime (5.94 h), so it is recorded ' +
      'as a training-free replication reference rather than a plotted point.',
  },
  {
    name: 'DeepParse',
    primaryUrl: 'https://arxiv.org/abs/2604.20553',
    leaderboardUrl: 'https://github.com/NightBaRron1412/DeepParse',
    comparableToOur2k: false,
    trainingRequired: true,
    note:
      "EASE'26 hybrid parser: an offline LoRA-tuned LLM (DeepSeek-R1-Distill-Llama-8B) synthesizes " +
      'regex masks from 50 labelled examples per system, then a deterministic extended Drain applies them ' +
      'online. Paper reports 16-dataset macro PA 97.6 / GA 94.1 and ~100x faster than per-line LLM ' +
      'inference. Its labelled mask synthesis, supervised fine-tuning and PA/GA-only table are not the ' +
      'training-free strict PA/FTA measurement on our 2k axis, so it is a reference, not a plotted point.',
  },
  {
    name: 'EFParser',
    primaryUrl: 'https://arxiv.org/abs/2601.22590',
    leaderboardUrl: 'https://arxiv.org/abs/2601.22590',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      "FSE'26 unsupervised parser for small (<10B) LLMs: a dual tree-bucket cache with adaptive template " +
      'merging and a correction gatekeeper that validates every LLM template before caching, plus ' +
      'similarity/diversity exemplar selection. Evaluated on 14 LogHub-2.0 datasets at 8B, it reports an ' +
      'average 12.5% improvement across metrics over baselines (and up to +23.8% GA / +50.6% template ' +
      'accuracy over LILAC without ICL variant). No strict 16-corpus PA/FTA macro, so it is not on the ' +
      'token axis; its cache-validation gate is a training-free replication target.',
  },
  {
    name: 'MicLog',
    primaryUrl: 'https://arxiv.org/abs/2601.07005',
    leaderboardUrl: 'https://arxiv.org/abs/2601.07005',
    comparableToOur2k: false,
    trainingRequired: true,
    note:
      "AAAI'26 ProgMeta-ICL parser: meta-trains Qwen-2.5-3B progressively from zero-shot to k-shot with " +
      'weighted DBSCAN sampling, enhanced BM25 demonstration selection and a multi-level pre-query cache. ' +
      'On the 14 LogHub-2.0 datasets it reports PA 97.6 / PTA 95.3 / RTA 90.5 (+10.3% PA and 42.4% less ' +
      'parsing time than AdaParser). Meta-training and prompt examples need labels and the metric set is ' +
      'PA/PTA/RTA rather than our strict FTA, so it is a reference only.',
  },
  {
    name: 'InferLog',
    primaryUrl: 'https://arxiv.org/abs/2507.08523',
    leaderboardUrl: 'https://github.com/wiluen/InferLog',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      "ICSE'26 inference accelerator for online LLM log parsing on vLLM: Prefix-aware ICL Refinement " +
      'matches, modifies and reorders demonstrations for KV prefix-cache reuse, with attention-based MAML ' +
      'and SMBO scheduling tuning. On Loghub-2k it cuts p95 latency 43.02% and raises throughput 2.14x ' +
      'while accuracy deltas stay within +0.7/-0.1/0/+0.3 (PA/PTA/RTA/GA). It is an efficiency layer over ' +
      'existing parsers rather than a new accuracy point, so it is not plotted.',
  },
  {
    name: 'TRAIL',
    primaryUrl: 'https://arxiv.org/abs/2609.25261',
    leaderboardUrl: 'https://arxiv.org/abs/2609.25261',
    comparableToOur2k: false,
    trainingRequired: false,
    note:
      '2026 rare-group parser: studies LogHub-2.0 groups with fewer than five messages (~20% of templates, ' +
      '<0.01% of messages) and augments them with LLM-generated template-consistent values before ' +
      'diversity sampling, inference and validation. Reports +19% parsing accuracy on rare groups over ' +
      'the strongest baseline and up to +41% when added to existing LLM parsers; no full 16-corpus FTA ' +
      'macro is published, so it informs long-tail reviewers rather than the plotted axis.',
  },
];

/** Training-free leaders: the set this project can learn from and reimplement without training. */
export function replicationTargets(): readonly SotaLeader[] {
  return SOTA_LEADERS.filter((leader) => !leader.trainingRequired);
}

/** Training-based leaders: recorded as SOTA references, explicitly outside the replication set. */
export function trainingBasedReferences(): readonly SotaLeader[] {
  return SOTA_LEADERS.filter((leader) => leader.trainingRequired);
}
