/**
 * Template canonicalization utilities.
 *
 * The parser produces *typed* templates (`User <*> logged in from <IP>`) because
 * typed placeholders carry downstream value: they let aggregation distinguish
 * "count by port" from "count by user", and they make exports self-describing.
 *
 * The research community, however, scores against *abstract* templates in which
 * every variable is `<*>` (Loghub oracle `EventTemplate` format). A typed
 * template compared verbatim against an oracle template would be scored as
 * wrong, which would hide real gains.
 *
 * Therefore every externally reported number must go through
 * {@link toAbstractTemplate} first, and the product must expose both views.
 */

import { DEFAULT_PLACEHOLDER_LEXICON, type PlaceholderLexicon } from './PlaceholderLexicon.js';

/** Options for {@link toAbstractTemplate}. */
export interface AbstractTemplateOptions {
  /**
   * Merge runs of placeholders into one `<*>`, mirroring LogBatcher's CV rule.
   *
   * Off by default: the oracle format keeps position count, so collapsing is only
   * safe for display and aggregation.
   */
  readonly collapseConsecutive?: boolean;
  /**
   * Placeholder vocabulary. Defaults to the built-in one.
   *
   * A caller with a custom masking chain must pass the lexicon derived from that
   * chain, otherwise the chain's own placeholders (`<ORDER_ID>`) stay typed in a
   * form that is supposed to be abstract.
   */
  readonly lexicon?: PlaceholderLexicon;
}

/**
 * True when the token is a placeholder rather than literal text.
 *
 * Only known names count. `<init>`, `<ok>` and `<T>` are text: a Java stack frame,
 * a status marker and a template argument are literals, and treating them as
 * variables is how two distinct events become indistinguishable.
 */
export function isPlaceholder(
  token: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  return lexicon.isPlaceholderToken(token);
}

/** True when the token is the generic wildcard placeholder. */
export function isWildcard(token: string): boolean {
  return token === '<*>';
}

/**
 * Collapse whitespace so that templates produced by different code paths
 * (token joining, string templating, LLM output) compare equal.
 */
export function normalizeTemplateWhitespace(template: string): string {
  return template.trim().replace(/\s+/g, ' ');
}

/**
 * Convert a typed template to the abstract `<*>` form used by the literature.
 *
 * @example
 * toAbstractTemplate('User <*> logged in from <IP>') // 'User <*> logged in from <*>'
 * toAbstractTemplate('at Thread.run(<init>)')        // 'at Thread.run(<init>)'
 */
export function toAbstractTemplate(
  template: string,
  options: AbstractTemplateOptions = {},
): string {
  const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
  const abstracted = lexicon.abstractTemplate(normalizeTemplateWhitespace(template));

  if (!options.collapseConsecutive) return abstracted;

  return abstracted
    .replace(/(?:<\*>\s*){2,}/g, '<*> ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Stable identity for a template, suitable as an aggregation key or a label
 * value in Loki/OTel exports.
 *
 * The identity is derived from the abstract form so that refinements which only
 * change a placeholder's *type* do not fork an event type in dashboards.
 */
export function templateIdentity(template: string, lexicon?: PlaceholderLexicon): string {
  return toAbstractTemplate(template, lexicon === undefined ? {} : { lexicon });
}

/** Split a template into tokens on whitespace. */
export function tokenizeTemplate(template: string): string[] {
  return normalizeTemplateWhitespace(template)
    .split(' ')
    .filter((token) => token.length > 0);
}
