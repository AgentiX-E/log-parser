/**
 * An oracle provider: the control plane measured with a perfect model.
 *
 * Every number in the hybrid table is the product of two things a real run cannot
 * separate — *what the model said* and *what the control plane did with it*. The
 * first hybrid readback (docs 12) showed the second term dominated: with
 * partitioning on, a wrong merge destroyed two events and cost 14.4pp on HDFS,
 * while with partitioning off the model's contribution netted to exactly zero.
 * Measuring a cheaper prompt therefore says nothing about whether the *path* can
 * reach an answer.
 *
 * This provider removes the first term. It answers every extraction question with
 * the corpus's own annotation for the lines it was shown, so a run of
 * `engine+oracle` is the upper bound of any model-driven path through the shipped
 * control plane: partitioning, sampling, packing, post-processing, per-cluster
 * adoption and review all run unmodified, and only the words change.
 *
 * Two consequences make the number worth having:
 *
 * - If the oracle cannot beat `engine`, no model can, and the remaining work is
 *   not prompting — it is the gate, the partitioning, or the token model.
 * - If it can, the gap between the oracle and a real run is the entire value of
 *   prompt engineering, which is then a number rather than a hope.
 *
 * It is **not** a system anyone can run: it consumes the answer key. It exists so
 * that the answer key is used once, in a measurement, instead of being assumed.
 *
 * Lookup is by the line with all whitespace removed. The control plane hands the
 * provider the *tokenized* line (delimiters re-spaced), and tokenization only
 * inserts spaces, so stripping them recovers the raw line for every sample that
 * came from the corpus. A key that two different annotations share is dropped
 * rather than guessed: an ambiguous lookup would silently score the wrong answer.
 */
import type {
  IBatchLLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '@agentix-e/log-parser-core';
import type { BenchmarkCorpus } from '@agentix-e/log-parser-core';

/** Strip every whitespace character; the inverse of "tokenize and join with spaces". */
function keyOf(line: string): string {
  return line.replace(/\s+/g, '');
}

/** The most frequent annotation among the samples, ties broken by text order. */
function majority(templates: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const template of templates) counts.set(template, (counts.get(template) ?? 0) + 1);

  let best = '';
  let bestCount = 0;
  for (const [template, count] of counts) {
    if (count > bestCount || (count === bestCount && template < best)) {
      best = template;
      bestCount = count;
    }
  }
  return best;
}

export class OracleProvider implements IBatchLLMProvider {
  readonly modelId = 'oracle';
  readonly supportsBatching = true as const;

  private readonly answerByKey = new Map<string, string>();
  /** Samples the map could not answer, for the readback that accompanies a run. */
  private unanswered = 0;
  private answered = 0;

  constructor(corpus: BenchmarkCorpus) {
    const ambiguous = new Set<string>();
    for (let index = 0; index < corpus.lines.length; index++) {
      const key = keyOf(corpus.lines[index]!);
      const template = corpus.oracle[index]!;
      const existing = this.answerByKey.get(key);
      if (existing !== undefined && existing !== template) {
        ambiguous.add(key);
        continue;
      }
      this.answerByKey.set(key, template);
    }
    for (const key of ambiguous) this.answerByKey.delete(key);
  }

  /** Coverage of the answer key, so an oracle run can be read honestly. */
  get coverage(): { readonly answered: number; readonly unanswered: number } {
    return { answered: this.answered, unanswered: this.unanswered };
  }

  private answer(samples: readonly string[]): string {
    const templates: string[] = [];
    for (const sample of samples) {
      const template = this.answerByKey.get(keyOf(sample));
      if (template === undefined) this.unanswered += 1;
      else {
        this.answered += 1;
        templates.push(template);
      }
    }
    return templates.length === 0 ? '' : majority(templates);
  }

  async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    const template = this.answer(logSamples);
    return { template, variables: [], confidence: template === '' ? 0 : 1 };
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    return {
      templates: groups.map((group) => {
        const template = this.answer(group);
        return { template, variables: [], confidence: template === '' ? 0 : 1 };
      }),
    };
  }
}
