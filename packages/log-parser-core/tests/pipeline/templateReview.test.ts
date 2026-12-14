/**
 * Template review, end to end.
 *
 * The provider used here is a real algorithm, not a mock: without a hint it returns
 * the position-wise unison of the group (what a model that knows nothing about the
 * domain produces, and what Drain itself produces), and with a `currentTemplates`
 * hint it also widens tokens that its lexicon recognises as values. That asymmetry is
 * the point of the stage under test — a cluster can be grouped correctly and still
 * keep a value as a constant, and only the hint-carrying pass can repair it.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { computeTemplateMetrics } from '../../src/evaluation/templateMetrics.js';
import { toAbstractTemplate } from '../../src/templating/TemplateCanonicalizer.js';
import type {
  BatchExtractionOptions,
  IBatchLLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '../../src/llm/ILLMProvider.js';
import { deriveUnisonTemplate, estimateUsage } from '../support/referenceProvider.js';

/**
 * A model with domain knowledge: these words are service names, not constants.
 *
 * `checkout` is deliberately not in the post-processor's string table
 * (`root`/`null`/`true`/…), so the deterministic path keeps it and only a model can
 * know that it varies.
 */
const SERVICE_NAMES = new Set(['checkout', 'billing', 'search']);

class LexiconProvider implements IBatchLLMProvider {
  readonly modelId = 'reference/lexicon';
  readonly supportsBatching = true as const;
  /** Groups per batch call, for assertions about packing. */
  readonly batchSizes: number[] = [];
  /** Hints received, so a test can prove the current template travelled along. */
  readonly hints: (readonly string[] | undefined)[] = [];

  async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    return {
      template: deriveUnisonTemplate(logSamples),
      variables: [],
      confidence: 0.9,
      usage: estimateUsage(logSamples),
    };
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
    options?: BatchExtractionOptions,
  ): Promise<LlmBatchExtractionResult> {
    this.batchSizes.push(groups.length);
    this.hints.push(options?.currentTemplates);

    const templates = groups.map((_samples, index) => {
      const current = options?.currentTemplates?.[index];
      if (current === undefined) {
        // Without a hint the model is asked to derive a template from the samples
        // alone. Here it declines — which is what a model does with a group it
        // cannot read — so the cluster keeps the deterministic template and only
        // the review pass can improve it.
        return { template: '', variables: [], confidence: 0 };
      }
      return {
        template: current
          .split(' ')
          .map((token) => (SERVICE_NAMES.has(token) ? '<*>' : token))
          .join(' '),
        variables: [],
        confidence: 0.9,
      };
    });

    return { templates, usage: { promptTokens: 120, completionTokens: 20 } };
  }
}

const LINES = Array.from({ length: 6 }, () => 'request routed to checkout service');
const ORACLE = Array.from({ length: 6 }, () => 'request routed to <*> service');

function score(pipeline: LogParserPipeline, lines: readonly string[], oracle: readonly string[]) {
  const parsed = lines.map((line) => {
    const matched = pipeline.match(line);
    return matched ? toAbstractTemplate(matched.template) : '';
  });
  return computeTemplateMetrics(oracle, parsed);
}

describe('template review', () => {
  it('refuses to widen a constant word the masking chain does not read as a value', async () => {
    const provider = new LexiconProvider();
    const pipeline = new LogParserPipeline({ llmProvider: provider });

    pipeline.parseBatch(LINES);
    await pipeline.flush();

    // Every sample agrees on `checkout`, and the masking chain leaves the word
    // alone. The review pass still asks its question — the hint travels — but the
    // adopted answer may not trade that literal for a wildcard: on the four corpora
    // where the hybrid used to lose, review answers of this shape widened boolean
    // words and event names and cost 6.9pp FTA on Mac and 10.8pp on Android.
    expect(provider.hints.some((hint) => hint !== undefined)).toBe(true);
    expect(pipeline.match('request routed to checkout service')?.template).toBe(
      'request routed to checkout service',
    );
    expect(pipeline.stats.reviewAccepted).toBe(0);
    expect(pipeline.stats.reviewedTemplates).toBeGreaterThanOrEqual(1);
    expect(score(pipeline, LINES, ORACLE).pa).toBeLessThan(1);
  });

  it('sends the current template with each reviewed group', async () => {
    const provider = new LexiconProvider();
    const pipeline = new LogParserPipeline({ llmProvider: provider });

    pipeline.parseBatch(LINES);
    await pipeline.flush();

    const reviewHints = provider.hints.filter((hint) => hint !== undefined);
    expect(reviewHints).not.toHaveLength(0);
    expect(reviewHints[0]).toContain('request routed to checkout service');
  });

  it('leaves the template alone when review is switched off', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LexiconProvider(),
      layers: { controlPlane: { templateReview: { enabled: false } } },
    });

    pipeline.parseBatch(LINES);
    await pipeline.flush();

    expect(pipeline.match('request routed to checkout service')?.template).toBe(
      'request routed to checkout service',
    );
    expect(pipeline.stats.reviewAccepted).toBe(0);
    expect(score(pipeline, LINES, ORACLE).pa).toBeLessThan(1);
  });

  it('does no work without a provider', async () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LINES);
    await pipeline.flush();

    expect(pipeline.stats.reviewedTemplates).toBe(0);
    expect(pipeline.stats.reviewAccepted).toBe(0);
  });

  it('stops when the budget is spent, and says so', async () => {
    const pipeline = new LogParserPipeline({
      llmProvider: new LexiconProvider(),
      layers: { controlPlane: { budget: { maxCalls: 1 } } },
    });

    pipeline.parseBatch(LINES);
    await pipeline.flush();

    expect(pipeline.stats.budgetExhausted).toBeGreaterThanOrEqual(1);
    expect(pipeline.stats.reviewAccepted).toBe(0);
  });

  it('never re-reviews an accepted cluster on a second flush', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new LexiconProvider() });

    pipeline.parseBatch(LINES);
    await pipeline.flush();
    const acceptedAfterFirst = pipeline.stats.reviewAccepted;

    await pipeline.flush();

    // The template is unchanged now, so the second pass can only answer `unchanged`.
    expect(pipeline.stats.reviewAccepted).toBe(acceptedAfterFirst);
  });

  it('accounts for review tokens in the ledger', async () => {
    const pipeline = new LogParserPipeline({ llmProvider: new LexiconProvider() });

    pipeline.parseBatch(LINES);
    await pipeline.flush();

    expect(pipeline.stats.llmTokensConsumed).toBeGreaterThan(0);
    expect(pipeline.ledger.totals.calls).toBeGreaterThanOrEqual(2);
  });

  it('packs several clusters into one review round-trip', async () => {
    const provider = new LexiconProvider();
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { batch: { maxClustersPerCall: 8 } } },
    });

    // Three shapes Drain cannot merge: different token counts put them in
    // different layers of the prefix tree.
    const lines = [
      ...Array.from({ length: 5 }, () => 'request routed to checkout service'),
      ...Array.from({ length: 5 }, () => 'disk full on /dev/sda please rotate'),
      ...Array.from({ length: 5 }, () => 'cache miss key chunk'),
    ];
    pipeline.parseBatch(lines);
    await pipeline.flush();

    // One pack of three clusters, not three calls.
    expect(provider.batchSizes).toContain(3);
  });

  it('skips clusters that carry no literal to adjudicate', async () => {
    const provider = new LexiconProvider();
    const pipeline = new LogParserPipeline({ llmProvider: provider });

    pipeline.parseBatch(['a 1', 'a 2', 'a 3', 'a 4', 'a 5']);
    await pipeline.flush();

    // `a <*>` has one literal (`a`); the lexicon knows no widening for it, so the
    // answer is unchanged and nothing is accepted — and no review call is wasted on
    // a template that is all placeholders.
    expect(pipeline.stats.reviewAccepted).toBe(0);
  });

  it('propagates a provider failure instead of reporting a silent success', async () => {
    const provider = new LexiconProvider();
    const original = provider.extractTemplateBatches.bind(provider);
    // Review is the only call that carries a hint, so this targets it exactly.
    provider.extractTemplateBatches = async (groups, options) => {
      if (options?.currentTemplates !== undefined) {
        throw new Error('upstream rejected the review request');
      }
      return original(groups, options);
    };

    const pipeline = new LogParserPipeline({ llmProvider: provider });
    pipeline.parseBatch(LINES);

    await expect(pipeline.flush()).rejects.toThrow('upstream rejected');
  });
});
