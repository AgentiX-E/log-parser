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
  type PlaceholderLexicon,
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

  const witnesses = {
    masked: plane.maskedTokens(line).join(' '),
    raw: plane.normalize(line),
  };
  return admits(matched.template, witnesses, pipeline.placeholderLexicon)
    ? { kind: 'admitted', template: matched.template }
    : { kind: 'denied', template: matched.template };
}

/** The two renderings of one line a template may be read against. */
export interface Witnesses {
  /** The line after the masking chain ran: what the cluster was built from. */
  readonly masked: string;
  /** The line's own text, tokenised the way the data plane tokenises it. */
  readonly raw: string;
}

/**
 * Whether a template admits a line, read against either rendering.
 *
 * The masked text is the chain's *rendering* of the line, and a rendering can be coarser
 * than the template mined from it. `ALPHA_DATE` claims a whole bracketed run and
 * `HOSTNAME` claims a whole dotted token, so either can swallow a literal the template's
 * own token keeps: the template says `com.apple.<*>`, the member's masked token is
 * `<HOSTNAME>`, and the two cannot meet — while the text the line actually wrote,
 * `com.apple.bsd.dirhelper`, satisfies the template exactly. Reading only the mask
 * therefore reports a template that admits its member as denying it: 56 Mac lines,
 * published as a defect of the engine, were a defect of this gate.
 *
 * The raw text is a second witness, and it is read **strictly**. A loose reading of raw
 * text would forgive every placeholder type (`<HOSTNAME>` accepting `foo-bar`, `<NUM>`
 * accepting `abc`) and the gate would stop seeing the defect it exists for. A run
 * template is a claim about a *span* of the line, so it is read against the raw text
 * alone — its placeholders validate the tokens they cover.
 */
export function admits(
  template: string,
  witnesses: Witnesses,
  lexicon?: PlaceholderLexicon,
): boolean {
  const matcher = new TemplateRegex(template, lexicon === undefined ? {} : { lexicon });
  if (hasRunToken(template)) return matcher.matchStrict(witnesses.raw);
  return matcher.matchLoose(witnesses.masked) || matcher.matchStrict(witnesses.raw);
}
