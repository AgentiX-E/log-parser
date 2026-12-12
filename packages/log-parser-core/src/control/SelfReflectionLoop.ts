import type { ILLMProvider, LlmTemplateResult } from '../llm/ILLMProvider.js';
import { TemplateRegex } from '../templating/TemplateRegex.js';

/** Token usage of a single LLM round-trip. */
export interface SelfReflectionUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** Result of a self-reflection run, including its cost footprint. */
export interface SelfReflectionResult extends LlmTemplateResult {
  /** Number of LLM round-trips actually performed (1..maxIterations). */
  readonly iterations: number;
  /** Share of the original samples covered by the returned template, in [0, 1]. */
  readonly coverage: number;
  /** Per-round token usage, in call order. Empty when the provider reports none. */
  readonly callUsages: readonly SelfReflectionUsage[];
}

/** Options for {@link SelfReflectionLoop}. */
export interface SelfReflectionOptions {
  /** Hard cap on LLM round-trips. This is a *budget*, not a retry count. */
  readonly maxIterations?: number;
  /**
   * Observe every round-trip, including the ones that are later superseded.
   * The pipeline uses this to keep an exact token ledger; without it, cost
   * accounting silently under-reports by (iterations - 1) calls per cluster.
   */
  readonly onCall?: (result: LlmTemplateResult, iteration: number) => void;
}

/**
 * Self-reflection loop for LLM template extraction.
 *
 * The loop is deliberately a *budgeted* loop with best-of retention:
 *
 * 1. Ask the provider for a template over the currently unmatched samples.
 * 2. Verify the template against those samples (structure + placeholder types).
 * 3. Keep the result if it covers more samples than the best so far.
 * 4. Re-ask with only the unmatched samples, until the budget is exhausted.
 *
 * Two behaviours differ from the previous implementation and matter for cost and
 * accuracy:
 *
 * - The budget is respected exactly. The old code looped `maxIterations` times
 *   and then performed one *extra* unconditional call, i.e. a budget of 3 cost 4
 *   calls in the worst case.
 * - The best template is retained instead of the last one. A later, worse guess
 *   used to destroy a good earlier template, which is a silent accuracy loss.
 *
 * Reference: LibreLog (ACM TOSEM 2026) caps self-reflection at three rounds and
 * reports +7pp PA from the mechanism, with a 3x cost ceiling.
 */
export class SelfReflectionLoop {
  private readonly maxIterations: number;
  private readonly onCall?: (result: LlmTemplateResult, iteration: number) => void;

  constructor(
    private readonly llmProvider: ILLMProvider,
    options: SelfReflectionOptions = {},
  ) {
    this.maxIterations = Math.max(1, options.maxIterations ?? 3);
    this.onCall = options.onCall;
  }

  /**
   * Iteratively refine a template until every sample is covered or the call
   * budget is exhausted. Always performs at least one call when samples exist.
   */
  async refine(logSamples: readonly string[]): Promise<SelfReflectionResult> {
    const total = logSamples.length;
    const callUsages: SelfReflectionUsage[] = [];

    let best: LlmTemplateResult | undefined;
    let bestCoverage = -1;
    let pending: readonly string[] = [...logSamples];
    let iterations = 0;

    for (let iteration = 0; iteration < this.maxIterations; iteration++) {
      if (pending.length === 0) break;

      const result = await this.llmProvider.extractTemplate(pending);
      iterations += 1;
      this.onCall?.(result, iteration);
      if (result.usage) {
        callUsages.push({
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
        });
      }

      const unmatched = this.verify(result.template, logSamples);
      // The loop only runs when samples were supplied, so `total` is positive.
      const coverage = (total - unmatched.length) / total;

      if (coverage > bestCoverage) {
        bestCoverage = coverage;
        best = result;
      }

      if (unmatched.length === 0) break;
      pending = unmatched;
    }

    const winner = best ?? { template: '', variables: [], confidence: 0 };
    return {
      ...winner,
      iterations,
      coverage: bestCoverage < 0 ? 0 : bestCoverage,
      callUsages,
    };
  }

  /**
   * Verify a template against log samples.
   *
   * Returns the samples that do NOT match. Matching uses the strict tier
   * (structure + placeholder type) so that a template which mislabels an IP as
   * a number is reported as not covering the sample.
   */
  verify(template: string, logs: readonly string[]): string[] {
    if (!template) return [...logs];
    const regex = new TemplateRegex(template);
    return logs.filter((log) => !regex.matchStrict(log));
  }
}
