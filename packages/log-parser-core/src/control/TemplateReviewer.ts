import type { LlmTemplateResult } from '../llm/ILLMProvider.js';

/**
 * One cluster offered for review: the template in force and the evidence for it.
 */
export interface ReviewCandidate {
  /** Drain cluster that owns this template. */
  readonly clusterId: number;
  /** Template currently in force, with typed placeholders. */
  readonly template: string;
  /** Member log lines, bounded by the caller. */
  readonly logs: readonly string[];
}

/** Why a review answer was or was not installed. */
export type ReviewReason =
  /** The answer differs, clears every gate, and replaces the template. */
  | 'accepted'
  /** The answer is the current template: nothing to write. */
  | 'unchanged'
  /** The answer carries no template. */
  | 'empty'
  /** The answer changes the token count, which the prefix tree cannot absorb. */
  | 'restructured'
  /** The answer is below the confidence floor. */
  | 'low-confidence'
  /** The answer does not explain enough of the cluster's own members. */
  | 'low-coverage'
  /** The answer removes a placeholder, i.e. turns a variable back into a constant. */
  | 'narrowed';

/** The verdict for one candidate. */
export interface ReviewDecision {
  readonly clusterId: number;
  readonly reason: ReviewReason;
  /** Template to install; the current one unless `reason` is `accepted`. */
  readonly template: string;
  readonly confidence: number;
  /** Share of sampled members the proposed template covers, in [0, 1]. */
  readonly coverage: number;
}

/** Tunables for {@link TemplateReviewer}. */
export interface TemplateReviewerConfig {
  /** Clusters with fewer members carry too little evidence to judge. */
  readonly minClusterSize: number;
  /** Hard ceiling on clusters reviewed per run; the largest are chosen first. */
  readonly maxClusters: number;
  /** Members shown to the model per cluster. */
  readonly samplesPerCluster: number;
  /** Minimum answer confidence to install it. */
  readonly minConfidence: number;
  /** Minimum share of sampled members the answer must explain. */
  readonly minCoverage: number;
  /** Tokenizer of the data plane, so coverage is measured the way Drain sees text. */
  readonly tokenize: (text: string) => string[];
}

/** Defaults chosen to make review cheap and conservative. */
export const DEFAULT_REVIEW_CONFIG: Omit<TemplateReviewerConfig, 'tokenize'> = {
  minClusterSize: 4,
  maxClusters: 512,
  samplesPerCluster: 3,
  minConfidence: 0.5,
  minCoverage: 0.9,
};

/** A token that is, or contains, a placeholder. */
const PLACEHOLDER = /<[^>]+>/;

/**
 * Judge what a model says about a template the pipeline already produced.
 *
 * The pipeline resolves *grouping* misses with the LLM today, but a cluster that
 * Drain grouped correctly can still keep a wrong literal: `user root` where the
 * recorded template is `user <*>`. Such a cluster never becomes a miss, so it never
 * reaches the model, and parsing accuracy stalls at the level a frequency heuristic
 * can reach. Review is the stage that closes that gap.
 *
 * It is deliberately conservative. The cluster's own members are the acceptance
 * test, so an answer that contradicts the evidence is rejected rather than written
 * through: a review pass can therefore leave accuracy unchanged, but cannot quietly
 * reduce it. Both the confidence and the coverage floors are part of that contract.
 */
export class TemplateReviewer {
  private readonly config: TemplateReviewerConfig;

  constructor(config: Partial<TemplateReviewerConfig> & Pick<TemplateReviewerConfig, 'tokenize'>) {
    this.config = { ...DEFAULT_REVIEW_CONFIG, ...config };
  }

  /**
   * Choose the clusters worth paying for.
   *
   * Largest first, because a wrong template on a 700-line cluster costs far more
   * accuracy than one on a 4-line cluster, and the budget is bounded. Candidates
   * whose template is all placeholders are dropped: there is no literal left to
   * adjudicate, so a model round-trip could only restructure the template.
   *
   * @param candidates - Every cluster with its members.
   * @param skip - Cluster ids already produced by a model, which must not be re-reviewed.
   */
  select(candidates: readonly ReviewCandidate[], skip?: ReadonlySet<number>): ReviewCandidate[] {
    const eligible = candidates.filter((candidate) => {
      if (candidate.logs.length < this.config.minClusterSize) return false;
      if (skip?.has(candidate.clusterId) === true) return false;
      return this.hasLiteral(candidate.template);
    });

    eligible.sort((left, right) => {
      const bySize = right.logs.length - left.logs.length;
      return bySize === 0 ? left.clusterId - right.clusterId : bySize;
    });

    return eligible.slice(0, this.config.maxClusters);
  }

  /**
   * The evidence shown to the model for one cluster.
   *
   * Distinct lines only: repeated identical lines add prompt tokens without adding
   * information about whether a position varies.
   */
  samples(candidate: ReviewCandidate): string[] {
    const distinct: string[] = [];
    const seen = new Set<string>();

    for (const log of candidate.logs) {
      if (seen.has(log)) continue;
      seen.add(log);
      distinct.push(log);
      if (distinct.length === this.config.samplesPerCluster) break;
    }

    return distinct;
  }

  /**
   * Share of `logs` that `template` explains.
   *
   * A position is explained when the template has a placeholder there, or when the
   * literal equals the observed token. A length mismatch explains nothing: the
   * template and the line do not describe the same shape.
   */
  coverage(template: string, logs: readonly string[]): number {
    if (logs.length === 0) return 0;

    const templateTokens = this.config.tokenize(template);
    if (templateTokens.length === 0) return 0;

    let covered = 0;
    for (const log of logs) {
      const tokens = this.config.tokenize(log);
      if (tokens.length !== templateTokens.length) continue;
      if (
        templateTokens.every((token, index) => PLACEHOLDER.test(token) || token === tokens[index])
      )
        covered++;
    }

    return covered / logs.length;
  }

  /**
   * Turn one answer into a verdict.
   *
   * Checks run cheapest-consequence first: an empty or restructured answer is
   * discarded before its confidence matters, and an unchanged answer is accepted
   * without asking for confidence, because writing the same template twice is a
   * no-op rather than a decision.
   */
  decide(candidate: ReviewCandidate, answer: LlmTemplateResult): ReviewDecision {
    const proposed = answer.template.trim().replace(/\s+/g, ' ');
    const coverage = this.coverage(proposed, this.samples(candidate));

    if (proposed.length === 0) {
      return this.reject(candidate, 'empty', answer.confidence, coverage);
    }

    if (this.config.tokenize(proposed).length !== this.config.tokenize(candidate.template).length) {
      return this.reject(candidate, 'restructured', answer.confidence, coverage);
    }

    if (proposed === candidate.template.trim().replace(/\s+/g, ' ')) {
      return this.reject(candidate, 'unchanged', answer.confidence, coverage);
    }

    // Monotone by construction: review may generalise a template, never specialise
    // it. Coverage cannot make this call — `user <*>` and `user root` both explain a
    // cluster whose members all say `user root`, so the counts have to decide. Without
    // this rule a review pass can *lower* accuracy, which is exactly what a first
    // version of it did when a model answered without seeing the current template.
    if (this.placeholderCount(proposed) < this.placeholderCount(candidate.template)) {
      return this.reject(candidate, 'narrowed', answer.confidence, coverage);
    }

    if (answer.confidence < this.config.minConfidence) {
      return this.reject(candidate, 'low-confidence', answer.confidence, coverage);
    }

    if (coverage < this.config.minCoverage) {
      return this.reject(candidate, 'low-coverage', answer.confidence, coverage);
    }

    return {
      clusterId: candidate.clusterId,
      reason: 'accepted',
      template: proposed,
      confidence: answer.confidence,
      coverage,
    };
  }

  private reject(
    candidate: ReviewCandidate,
    reason: ReviewReason,
    confidence: number,
    coverage: number,
  ): ReviewDecision {
    return {
      clusterId: candidate.clusterId,
      reason,
      template: candidate.template,
      confidence,
      coverage,
    };
  }

  /** Number of tokens that are, or contain, a placeholder. */
  private placeholderCount(template: string): number {
    return this.config.tokenize(template).filter((token) => PLACEHOLDER.test(token)).length;
  }

  /** True when at least one token is not a placeholder. */
  private hasLiteral(template: string): boolean {
    return this.config.tokenize(template).some((token) => !PLACEHOLDER.test(token));
  }
}
