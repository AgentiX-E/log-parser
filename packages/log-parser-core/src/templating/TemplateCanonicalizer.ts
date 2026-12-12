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

/** Any `<...>` placeholder, including the generic `<*>`. */
const PLACEHOLDER_PATTERN = /<([A-Za-z_*][A-Za-z0-9_*]*)>/g;

/** True when the token is a placeholder rather than literal text. */
export function isPlaceholder(token: string): boolean {
  return token.length > 2 && token.startsWith('<') && token.endsWith('>');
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
 * @param template - Typed or already-abstract template.
 * @param options.collapseConsecutive - Merge runs of placeholders into one
 *   `<*>`, mirroring LogBatcher's CV rule. Off by default: the oracle format
 *   keeps position count, so collapsing is only safe for display/aggregation.
 *
 * @example
 * toAbstractTemplate('User <*> logged in from <IP>') // 'User <*> logged in from <*>'
 */
export function toAbstractTemplate(
  template: string,
  options: { readonly collapseConsecutive?: boolean } = {},
): string {
  const abstracted = normalizeTemplateWhitespace(template).replace(
    PLACEHOLDER_PATTERN,
    (match, name: string) => (name === '*' ? match : '<*>'),
  );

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
export function templateIdentity(template: string): string {
  return toAbstractTemplate(template);
}

/** Split a template into tokens on whitespace. */
export function tokenizeTemplate(template: string): string[] {
  return normalizeTemplateWhitespace(template)
    .split(' ')
    .filter((token) => token.length > 0);
}
