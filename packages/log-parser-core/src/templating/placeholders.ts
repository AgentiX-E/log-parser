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
 *
 * The two regexes below are *shape* tests and say nothing about whether a name is
 * a real placeholder type: `<init>` is shaped like one. Counting therefore goes
 * through {@link PlaceholderLexicon}, which knows the vocabulary, while the
 * regexes stay exported because callers use them for cheap pre-filtering.
 */

import { DEFAULT_PLACEHOLDER_LEXICON, type PlaceholderLexicon } from './PlaceholderLexicon.js';

/** Matches a token that is entirely an angle-bracketed run. */
export const PLACEHOLDER_TOKEN = /^<[^>]+>$/;

/** Matches a token containing an angle-bracketed run anywhere, e.g. `core.<NUM>` or `<NUM>,`. */
export const HAS_PLACEHOLDER = /<[^>]+>/;

/** Split a template into tokens, dropping empty segments from repeated spaces. */
export function templateTokens(template: string): string[] {
  return template.split(/\s+/).filter((token) => token.length > 0);
}

/** Number of tokens that carry at least one known placeholder. */
export function countPlaceholderTokens(
  tokens: readonly string[],
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): number {
  return tokens.reduce((count, token) => (hasPlaceholder(token, lexicon) ? count + 1 : count), 0);
}

/** True when the token contains a known placeholder anywhere inside it. */
export function hasPlaceholder(
  token: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  if (!token.includes('<')) return false;
  for (const match of token.matchAll(/<[^<>\s]+>/g)) {
    const name = match[0].slice(1, -1);
    if (name === '*' || lexicon.has(name)) return true;
  }
  return false;
}

/** Convenience wrapper for a whole template string. */
export function countPlaceholders(
  template: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): number {
  return countPlaceholderTokens(templateTokens(template), lexicon);
}
