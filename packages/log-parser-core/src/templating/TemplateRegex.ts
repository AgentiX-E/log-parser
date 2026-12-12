/**
 * Template compilation and three-tier matching.
 *
 * A template is only useful if the engine can decide, without an LLM, whether
 * an incoming log line belongs to it. This module turns a template string into
 * two regular expressions:
 *
 * - **strict** — typed placeholders must also satisfy their type pattern
 *   (`<IP>` only accepts an IP-looking token). Strict hits never need an LLM.
 * - **loose** — every placeholder accepts any non-space run. A loose hit means
 *   "structure matches but a type does not", which is exactly the class of log
 *   where a cheap local decision is still possible.
 * - **none** — no structural match; this is the only tier that may justify an
 *   LLM call.
 *
 * The three-tier split is the mechanism behind LogParser-LLM (~272 LLM calls per
 * 3.6M-line dataset) and LibreLog (template memory + self-reflection). Keeping
 * `none` rare is what makes LLM cost collapse without hurting accuracy.
 *
 * This is the **only** template→regex compiler in the package. `PostProcessor`
 * used to carry a second one with its own vocabulary and its own anchoring rules,
 * and the two disagreed on three axes (inline placeholders, unknown types,
 * whitespace); the adoption gate consumed the stricter one and therefore refused
 * one cluster in five that the engine had templated itself. See
 * {@link PlaceholderLexicon} for the measurement.
 */

import { DEFAULT_PLACEHOLDER_LEXICON, PlaceholderLexicon } from './PlaceholderLexicon.js';

/** Result of matching a log line against a template. */
export type MatchTier = 'strict' | 'loose' | 'none';

/** Accepted placeholder categories. Every type the built-in chain or a model may emit. */
export type PlaceholderCategory =
  | 'IP'
  | 'NUM'
  | 'HEX'
  | 'PATH'
  | 'UUID'
  | 'EMAIL'
  | 'TIMESTAMP'
  | 'HOSTNAME'
  | 'URL'
  | 'BLOCK_ID'
  | 'HOST_PORT'
  | 'SYSLOG_NUM'
  | '*';

/** Configuration for {@link TemplateRegex}. */
export interface TemplateRegexOptions {
  /**
   * Placeholder vocabulary.
   *
   * Defaults to the built-in one. A caller with a custom masking chain should pass
   * the lexicon derived from that chain, otherwise the chain's own placeholders are
   * read as literal text.
   */
  readonly lexicon?: PlaceholderLexicon;
}

/** What a loose tier accepts in a placeholder position. */
const SET_PATTERN = String.raw`\S+`;

/** An angle-bracketed run with no whitespace, wherever it sits in the template. */
const PLACEHOLDER_SPLIT = /(<[^<>\s]+>)/;

/** Escape a literal string for use inside a RegExp. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a template string into strict/loose matchers.
 *
 * Whitespace between template tokens is treated as "one or more spaces" so that
 * padded and indented lines still match; everything else is literal.
 */
export class TemplateRegex {
  /** The normalized template this matcher was compiled from. */
  readonly template: string;
  /** Placeholder names in template order (empty string for literals). */
  readonly placeholders: readonly string[];
  private readonly strictRe: RegExp;
  private readonly looseRe: RegExp;

  constructor(template: string, options: TemplateRegexOptions = {}) {
    const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.template = template.trim().replace(/\s+/g, ' ');
    const placeholders: string[] = [];
    const strictParts: string[] = [];
    const looseParts: string[] = [];

    // Split on placeholders anywhere, not only on whole tokens: the masking chain
    // writes inside tokens (`id[<HEX>]`, `key=<NUM>`) and a token-level split
    // silently demoted those to literal text.
    const segments = this.template.split(PLACEHOLDER_SPLIT);
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      if (segment.length === 0) continue;

      const name = i % 2 === 1 ? segment.slice(1, -1) : '';
      // An unknown name is literal text. `<init>` is a stack frame, not a variable.
      if (name !== '' && (name === '*' || lexicon.has(name))) {
        placeholders.push(name);
        strictParts.push(`(?:${lexicon.patternFor(name)})`);
        looseParts.push(`(?:${SET_PATTERN})`);
        continue;
      }

      placeholders.push('');
      const literal = segment.replace(/\s+/g, ' ').trim();
      if (literal.length === 0) {
        // Pure separator between placeholders.
        strictParts.push(String.raw`\s*`);
        looseParts.push(String.raw`\s*`);
        continue;
      }

      // Preserve leading/trailing separators as optional whitespace.
      const leading = /^\s/.test(segment) ? String.raw`\s*` : '';
      const trailing = /\s$/.test(segment) ? String.raw`\s*` : '';
      // Escape first, *then* join on whitespace — never escape and then look for
      // `\ ` in the result. A literal that ends in a backslash (`failure\ ambient`)
      // escapes to `\\`, and a later search for backslash-space finds the second
      // half of that escape and rewrites it into `\s+`, so the template stops
      // matching the line it was built from. Splitting on whitespace before escaping
      // makes the two concerns independent.
      const escaped = literal
        .split(/\s+/)
        .map((word) => escapeRegExp(word))
        .join(String.raw`\s+`);
      strictParts.push(`${leading}${escaped}${trailing}`);
      looseParts.push(`${leading}${escaped}${trailing}`);
    }

    this.placeholders = placeholders;
    this.strictRe = new RegExp(`^\\s*${strictParts.join('')}\\s*$`);
    this.looseRe = new RegExp(`^\\s*${looseParts.join('')}\\s*$`);
  }

  /** True when the log satisfies the structure *and* every placeholder type. */
  matchStrict(log: string): boolean {
    return this.strictRe.test(log);
  }

  /** True when the log satisfies the structure, regardless of placeholder types. */
  matchLoose(log: string): boolean {
    return this.looseRe.test(log);
  }

  /** Classify a log line into one of the three tiers. */
  matchTier(log: string): MatchTier {
    if (this.strictRe.test(log)) return 'strict';
    if (this.looseRe.test(log)) return 'loose';
    return 'none';
  }
}
