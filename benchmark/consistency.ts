/**
 * One definition of "this line is admitted by its template".
 *
 * Two tools ask the question — the 32,000-line gate that runs in CI, and the
 * full-scale run over millions of lines — and they must ask it the same way, or
 * the second one becomes a second definition of correctness. Everything about
 * *how* to ask lives here so neither tool can drift from the other.
 *
 * The question is asked of the memory's final answer rather than of the answer a
 * batch happened to return: a cluster that was rewritten after a line joined it is
 * still the cluster that line is in, and the template a reader will get tomorrow is
 * the one that has to account for it.
 */

import {
  DrainDataPlane,
  TemplateRegex,
  hasRunToken,
  type LogParserPipeline,
} from '@agentix-e/log-parser-core';

/** What one line's verdict is made of. */
export interface LineVerdict {
  /** `unmatched` — the memory has no template for the line; `denied` — it has one that refuses it. */
  readonly kind: 'admitted' | 'unmatched' | 'denied';
  /** The template the memory holds for it, when there is one. */
  readonly template?: string;
}

/**
 * Ask whether a line's own event admits it.
 *
 * Masking is stateless: the same chain over the same line yields the same tokens,
 * which is what lets a twin data plane reproduce the text a cluster was built from
 * without reaching into the pipeline's private state.
 */
export function admitLine(
  pipeline: LogParserPipeline,
  plane: DrainDataPlane,
  line: string,
): LineVerdict {
  const matched = pipeline.match(line);
  if (matched === null) return { kind: 'unmatched' };

  const matcher = new TemplateRegex(matched.template, { lexicon: pipeline.placeholderLexicon });
  // A run template validates each placeholder *type* against the token it covers, so
  // it has to be read against the line itself: the masked text substitutes `<NUM>`
  // for the value, and `<NUM>` is not a number. Every other template is asked through
  // the loose tier, where a placeholder stands for any token, and there the masked
  // text is the right witness — it is the text the cluster was built from.
  const text = hasRunToken(matched.template)
    ? plane.normalize(line)
    : plane.maskedTokens(line).join(' ');

  return matcher.matchLoose(text)
    ? { kind: 'admitted', template: matched.template }
    : { kind: 'denied', template: matched.template };
}
