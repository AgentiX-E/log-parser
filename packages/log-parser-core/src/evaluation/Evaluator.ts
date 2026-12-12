import {
  computeTemplateMetrics,
  TemplateMetricsInputError,
  type TemplateMetrics,
} from './templateMetrics.js';

/** One parsed line. */
export interface ParsedLogEntry {
  readonly logId: string;
  /** Final template string produced by the parser. */
  readonly template: string;
  /** @deprecated Kept for backwards compatibility; grouping uses `template`. */
  readonly eventId?: string;
}

/** One oracle line. */
export interface GroundTruthEntry {
  readonly logId: string;
  /** Oracle template string. */
  readonly template: string;
  /** @deprecated Kept for backwards compatibility; grouping uses `template`. */
  readonly eventId?: string;
}

/** Full evaluation result. */
export interface ParsingEvaluationResult extends TemplateMetrics {
  /**
   * Average normalized Levenshtein distance between parsed and oracle template.
   * Informational only — it is **not** part of TA-Eval-Rep and must never be
   * quoted alongside GA/PA/FTA as if it were.
   */
  readonly ned: number;
}

/**
 * Log parsing evaluator.
 *
 * Semantics come from {@link computeTemplateMetrics}, which is a faithful port
 * of the TA-Eval-Rep suite used by Loghub-2.0 and by recent SOTA papers. The
 * previous implementation diverged in two ways that mattered:
 *
 * - It grouped by caller-supplied `eventId` rather than by template string, so
 *   two clusters that produced the same template were scored as different
 *   events, and one cluster reused across two templates scored as one.
 * - PTA/RTA/FTA were computed from token alignment, which forced RTA === PTA and
 *   therefore FTA === PTA. FTA is now a real template-level F1.
 *
 * Callers that want to compare against published numbers must feed *abstract*
 * templates (`<*>` placeholders). Use `toAbstractTemplate()` before evaluating
 * if the parser emitted typed placeholders.
 */
export class Evaluator {
  evaluate(
    parsed: readonly ParsedLogEntry[],
    groundTruth: readonly GroundTruthEntry[],
  ): ParsingEvaluationResult {
    const gtByLogId = new Map(groundTruth.map((entry) => [entry.logId, entry]));

    const oracle: string[] = [];
    const produced: string[] = [];
    let nedTotal = 0;
    let nedCount = 0;
    const orphans: string[] = [];

    for (const entry of parsed) {
      const gt = gtByLogId.get(entry.logId);
      if (!gt) {
        orphans.push(entry.logId);
        continue;
      }
      oracle.push(gt.template);
      produced.push(entry.template);
      nedTotal += this.levenshteinRatio(entry.template, gt.template);
      nedCount += 1;
    }

    // Silently dropping unaligned rows changes the denominator and therefore the
    // score. That is exactly the failure mode that produced a "0% accuracy"
    // incident in a sibling project, so it is a hard error here.
    if (orphans.length > 0) {
      throw new TemplateMetricsInputError(
        `parsed entries have no ground-truth counterpart: ${orphans.slice(0, 5).join(', ')}${orphans.length > 5 ? '…' : ''}`,
      );
    }

    const metrics = computeTemplateMetrics(oracle, produced);
    return {
      ...metrics,
      ned: nedCount > 0 ? nedTotal / nedCount : 0,
    };
  }

  /** Normalized Levenshtein distance in [0, 1]; 0 means identical. */
  private levenshteinRatio(a: string, b: string): number {
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 0;

    const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
      new Array<number>(b.length + 1).fill(0),
    );
    for (let i = 0; i <= a.length; i++) dp[i]![0] = i;
    for (let j = 0; j <= b.length; j++) dp[0]![j] = j;

    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i]![j] = Math.min(
          dp[i - 1]![j]! + 1,
          dp[i]![j - 1]! + 1,
          dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }
    }
    return dp[a.length]![b.length]! / maxLen;
  }
}
