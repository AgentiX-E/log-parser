/**
 * Placeholder detection in template token space.
 *
 * A template is a sequence of tokens; some are literals (`user`, `closed`) and
 * some are placeholders (`<*>`, `<NUM>`, `<IP>`). Two questions come up wherever
 * a proposed template is compared against an existing one, and both are answered
 * here so that every caller compares with the same rule:
 *
 * - does this token carry a placeholder at all (`core.<NUM>` does, `<NUM>,` does);
 * - how many placeholders does the whole template carry.
 *
 * The second count is what makes widening monotone: a proposal that carries
 * fewer placeholders than the incumbent has narrowed the template, and narrowing
 * is the error mode that turns `user <*>` back into `user root`.
 */

/** Matches a token that is entirely a placeholder. */
export const PLACEHOLDER_TOKEN = /^<[^>]+>$/;

/** Matches a token containing a placeholder anywhere, e.g. `core.<NUM>` or `<NUM>,`. */
export const HAS_PLACEHOLDER = /<[^>]+>/;

/** Split a template into tokens, dropping empty segments from repeated spaces. */
export function templateTokens(template: string): string[] {
  return template.split(/\s+/).filter((token) => token.length > 0);
}

/** Number of tokens that carry at least one placeholder. */
export function countPlaceholderTokens(tokens: readonly string[]): number {
  return tokens.reduce((count, token) => (HAS_PLACEHOLDER.test(token) ? count + 1 : count), 0);
}

/** Convenience wrapper for a whole template string. */
export function countPlaceholders(template: string): number {
  return countPlaceholderTokens(templateTokens(template));
}
