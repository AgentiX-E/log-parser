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

import { RunTemplate, hasRunToken } from './RunTemplate.js';
import { DEFAULT_PLACEHOLDER_LEXICON, PlaceholderLexicon } from './PlaceholderLexicon.js';
import { escapeRegExp } from './escape.js';
import { TokenTemplateMatcher, isRegExpOverflowError } from './TokenTemplate.js';

export { escapeRegExp };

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
  private readonly lexicon: PlaceholderLexicon;
  private strictRe: RegExp | null;
  private looseRe: RegExp | null;
  private fallbackStrict: TokenTemplateMatcher | null = null;
  private fallbackLoose: TokenTemplateMatcher | null = null;
  /**
   * The run-aware reader, when the template has one.
   *
   * A run placeholder is not a regex: it stands for a *span* of tokens, and compiling it
   * as `\S+` makes the template deny the very lines it was built from — 947 of them on
   * Proxifier, which the self-consistency gate reads as the engine contradicting itself.
   * The compile still happens (the regex is what a caller inspects), but membership is
   * answered by the matcher that understands the placeholder.
   */
  private readonly run: RunTemplate | null;

  constructor(template: string, options: TemplateRegexOptions = {}) {
    const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.lexicon = lexicon;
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
        // An **empty value**: a key with nothing after it (`rhost=`). The field is
        // present and holds nothing, which is one of the renderings a value has — the
        // annotation writes `rhost=<*>` for 489 Linux lines and a separate `rhost=` for
        // the one that reports nothing. Reading it needs both ends of the token:
        // the literal before the placeholder must *be* a key (`rhost=`, `k:`), and the
        // placeholder must end the token. Anything else is a different claim — `<*>` as
        // its own token still demands a token, or every template would match every line.
        // The segments around a placeholder always exist: a placeholder is an odd index,
        // and `split` keeps an empty trailing segment when the template ends on one — so
        // "the placeholder ends the token" is that empty segment as well as a separator.
        const keyed = /[=:]$/.test(segments[i - 1]!) && !/^\S/.test(segments[i + 1]!);
        // Strict is a claim about the value as well as the position, and nothing is not
        // a number, so only the type-free placeholder may stand for nothing. Loose is the
        // tier that forgives a type, so it admits the empty field whatever the name.
        const strictPattern = keyed && name === '*' ? String.raw`\S*` : lexicon.patternFor(name);
        strictParts.push(`(?:${strictPattern})`);
        looseParts.push(keyed ? String.raw`(?:\S*)` : `(?:${SET_PATTERN})`);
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
    let strictRe: RegExp | null = null;
    let looseRe: RegExp | null = null;
    try {
      strictRe = new RegExp(`^\\s*${strictParts.join('')}\\s*$`);
      looseRe = new RegExp(`^\\s*${looseParts.join('')}\\s*$`);
    } catch (error) {
      if (!isRegExpOverflowError(error)) throw error;
    }
    this.strictRe = strictRe;
    this.looseRe = looseRe;
    this.run = hasRunToken(this.template) ? new RunTemplate(this.template, { lexicon }) : null;
  }

  /** True when the log satisfies the structure *and* every placeholder type. */
  matchStrict(log: string): boolean {
    if (this.run !== null) return this.run.matches(log);
    if (this.strictRe !== null) {
      try {
        return this.strictRe.test(log);
      } catch (error) {
        if (!isRegExpOverflowError(error)) throw error;
        this.strictRe = null;
      }
    }
    this.fallbackStrict ??= new TokenTemplateMatcher(this.template, {
      lexicon: this.lexicon,
      strict: true,
    });
    return this.fallbackStrict.matches(log);
  }

  /** True when the log satisfies the structure, regardless of placeholder types. */
  matchLoose(log: string): boolean {
    if (this.run !== null) return this.run.matches(log);
    if (this.looseRe !== null) {
      try {
        return this.looseRe.test(log);
      } catch (error) {
        if (!isRegExpOverflowError(error)) throw error;
        this.looseRe = null;
      }
    }
    this.fallbackLoose ??= new TokenTemplateMatcher(this.template, {
      lexicon: this.lexicon,
      strict: false,
    });
    return this.fallbackLoose.matches(log);
  }

  /**
   * Classify a log line into one of the three tiers.
   *
   * A run template has no looser reading: every placeholder it carries is validated
   * against the token it covers, so a hit is a strict hit by construction.
   */
  matchTier(log: string): MatchTier {
    if (this.matchStrict(log)) return 'strict';
    if (this.matchLoose(log)) return 'loose';
    return 'none';
  }
}
