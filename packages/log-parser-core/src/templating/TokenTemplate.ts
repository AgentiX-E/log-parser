/**
 * Regex-independent template matching for lines that the regex engine refuses.
 *
 * V8 caps a regular expression's compiled size and stack depth, so a template
 * derived from an oversized token (`x` repeated 50,000 times) or a line with
 * thousands of columns (`a a a …` 5,000 times) compiles to a `SyntaxError`
 * (`Regular expression too large` / `Stack overflow`). The engine's job is to
 * describe the line, not to fail on it, so this module walks the normalized
 * template tokens against the line's tokens without building one giant pattern.
 *
 * The token-level compiler is deliberately the same grammar {@link TemplateRegex}
 * uses: literal text is escaped, `<name>` is a placeholder only when the lexicon
 * knows it (or it is `*`), unknown `<NAME>` stays literal, a placeholder ending a
 * token after `=` or `:` accepts an empty value, and a placeholder whose pattern
 * can match whitespace may span several line tokens. The regex path stays the
 * primary implementation; this matcher is used only when that path cannot run.
 */

import type { PlaceholderLexicon } from './PlaceholderLexicon.js';
import { DEFAULT_PLACEHOLDER_LEXICON } from './PlaceholderLexicon.js';
import { escapeRegExp } from './escape.js';

/** An angle-bracketed run with no whitespace, wherever it sits in a token. */
const PLACEHOLDER_SPLIT = /(<[^<>\s]+>)/;

/** A matcher over one whitespace-free token (or a joined span). */
export interface TokenTester {
  test(value: string): boolean;
}

type Segment =
  | { readonly kind: 'literal'; readonly text: string }
  | {
      readonly kind: 'placeholder';
      readonly name: string;
      readonly keyed: boolean;
      readonly pattern: string;
    };

/** Compiled placeholder patterns, keyed by source. Bounded by the lexicon size. */
const PLACEHOLDER_REGEX_CACHE = new Map<string, RegExp>();

function placeholderRegex(source: string): RegExp {
  let compiled = PLACEHOLDER_REGEX_CACHE.get(source);
  if (compiled === undefined) {
    compiled = new RegExp(`^(?:${source})$`);
    PLACEHOLDER_REGEX_CACHE.set(source, compiled);
  }
  return compiled;
}

/**
 * True when an error is the JavaScript regex engine refusing an oversized
 * pattern or recursion depth — the condition this module exists to route around.
 */
export function isRegExpOverflowError(error: unknown): boolean {
  if (!(error instanceof SyntaxError) && !(error instanceof RangeError)) return false;
  return /regular expression too large|stack overflow|maximum call stack/i.test(error.message);
}

/** Parse one token into literal and placeholder segments. */
function parseToken(token: string, lexicon: PlaceholderLexicon, strict: boolean): Segment[] {
  const raw = token.split(PLACEHOLDER_SPLIT);
  const segments: Segment[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const segment = raw[index]!;
    if (segment.length === 0) continue;
    if (index % 2 === 1) {
      const name = segment.slice(1, -1);
      if (name === '*' || lexicon.has(name)) {
        const before = raw[index - 1]!;
        const after = raw[index + 1]!;
        const keyed = /[=:]$/.test(before) && !/^\S/.test(after);
        let pattern: string;
        if (!strict) pattern = keyed ? String.raw`\S*` : String.raw`\S+`;
        else if (keyed && name === '*') pattern = String.raw`\S*`;
        else pattern = lexicon.patternFor(name);
        segments.push({ kind: 'placeholder', name, keyed, pattern });
        continue;
      }
    }
    segments.push({ kind: 'literal', text: segment });
  }
  return segments;
}

/** Match a sequence of segments against one value, optionally collecting captures. */
function walkSegments(
  segments: readonly Segment[],
  value: string,
  captures: string[] | null,
): boolean {
  const walk = (index: number, position: number): boolean => {
    if (index === segments.length) return position === value.length;
    const segment = segments[index]!;
    if (segment.kind === 'literal') {
      if (!value.startsWith(segment.text, position)) return false;
      return walk(index + 1, position + segment.text.length);
    }
    const pattern = placeholderRegex(segment.pattern);
    const next = segments[index + 1];
    if (next !== undefined && next.kind === 'literal') {
      let at = value.indexOf(next.text, position);
      while (at !== -1) {
        const captured = value.slice(position, at);
        if (pattern.test(captured)) {
          captures?.push(captured);
          if (walk(index + 1, at)) return true;
          captures?.pop();
        }
        at = value.indexOf(next.text, at + 1);
      }
      return false;
    }
    for (let end = position; end <= value.length; end += 1) {
      const captured = value.slice(position, end);
      if (!pattern.test(captured)) continue;
      captures?.push(captured);
      if (walk(index + 1, end)) return true;
      captures?.pop();
    }
    return false;
  };
  return walk(0, 0);
}

/**
 * A token-level pattern for one template token.
 *
 * Compiling a small anchored regex stays the fast path; tokens too large to
 * compile (or whose compiled pattern overflows at execution time) fall back to
 * literal/segment matching with the same placeholder patterns.
 */
export class TokenPatternMatcher implements TokenTester {
  /** Placeholder names in template order. */
  readonly names: readonly string[];
  /** True when a placeholder can cover whitespace and therefore several line tokens. */
  readonly spansMultiple: boolean;
  private readonly segments: readonly Segment[];
  private readonly literal: string | null;
  private compiled: RegExp | null;

  constructor(token: string, lexicon: PlaceholderLexicon, strict: boolean) {
    this.segments = parseToken(token, lexicon, strict);
    this.names = this.segments
      .filter(
        (segment): segment is Extract<Segment, { kind: 'placeholder' }> =>
          segment.kind === 'placeholder',
      )
      .map((segment) => segment.name);
    const hasPlaceholder = this.segments.length > 1 || this.segments[0]?.kind === 'placeholder';
    if (!hasPlaceholder) {
      this.literal = token;
      this.compiled = null;
      this.spansMultiple = false;
      return;
    }
    this.literal = null;
    this.spansMultiple = this.segments.some(
      (segment) => segment.kind === 'placeholder' && segment.pattern.includes('\\s'),
    );
    const source = this.segments
      .map((segment) =>
        segment.kind === 'literal' ? escapeRegExp(segment.text) : `(?:${segment.pattern})`,
      )
      .join('');
    let compiled: RegExp | null = null;
    try {
      compiled = new RegExp(`^(?:${source})$`);
    } catch (error) {
      if (!isRegExpOverflowError(error)) throw error;
    }
    this.compiled = compiled;
  }

  test(value: string): boolean {
    if (this.literal !== null) return value === this.literal;
    if (this.compiled !== null) {
      try {
        return this.compiled.test(value);
      } catch (error) {
        if (!isRegExpOverflowError(error)) throw error;
        // V8 compiles the pattern lazily; an oversized one fails at execution.
        this.compiled = null;
      }
    }
    return walkSegments(this.segments, value, null);
  }

  /**
   * Captured placeholder values for a token that matches, or `null` when it does
   * not. Uses the segment walker so captures exist even when the fast regex ran.
   */
  capture(value: string): string[] | null {
    if (this.literal !== null) return value === this.literal ? [] : null;
    const captures: string[] = [];
    return walkSegments(this.segments, value, captures) ? captures : null;
  }
}

/** Options for {@link TokenTemplateMatcher}. */
export interface TokenTemplateOptions {
  readonly lexicon?: PlaceholderLexicon;
  /** Strict validates placeholder types; loose accepts any non-space run. */
  readonly strict?: boolean;
}

/**
 * Match a whitespace-normalized template against a line without a whole-template regex.
 */
export class TokenTemplateMatcher {
  private readonly tokens: readonly TokenPatternMatcher[];

  constructor(template: string, options: TokenTemplateOptions = {}) {
    const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    const strict = options.strict ?? true;
    const normalized = template.trim().replace(/\s+/g, ' ');
    this.tokens =
      normalized.length === 0
        ? []
        : normalized.split(' ').map((token) => new TokenPatternMatcher(token, lexicon, strict));
  }

  matches(text: string): boolean {
    const trimmed = text.trim();
    const lineTokens = trimmed.length === 0 ? [] : trimmed.split(/\s+/);
    let reachable = new Set<number>([0]);
    for (const token of this.tokens) {
      const next = new Set<number>();
      for (const position of reachable) {
        if (token.spansMultiple) {
          for (let end = position + 1; end <= lineTokens.length; end += 1) {
            if (token.test(lineTokens.slice(position, end).join(' '))) next.add(end);
          }
        } else if (position < lineTokens.length && token.test(lineTokens[position]!)) {
          next.add(position + 1);
        }
      }
      if (next.size === 0) return false;
      reachable = next;
    }
    return reachable.has(lineTokens.length);
  }
}

/**
 * Extract placeholder values from a token-aligned line.
 *
 * This is the fallback for {@link DrainDataPlane} when drain-ts's regex builder
 * refuses an oversized template. It returns `null` when the tokens cannot be
 * aligned one-to-one (a masking rule collapsed several raw tokens into one
 * placeholder), because guessing an alignment is worse than reporting none.
 */
export function extractTokenParameters(
  template: string,
  line: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): { value: string; maskName: string }[] | null {
  const templateTokens = template.trim().length === 0 ? [] : template.trim().split(/\s+/);
  const lineTokens = line.trim().length === 0 ? [] : line.trim().split(/\s+/);
  if (templateTokens.length !== lineTokens.length) return null;
  const parameters: { value: string; maskName: string }[] = [];
  for (let index = 0; index < templateTokens.length; index += 1) {
    const matcher = new TokenPatternMatcher(templateTokens[index]!, lexicon, true);
    if (matcher.names.length === 0) continue;
    const captures = matcher.capture(lineTokens[index]!);
    if (captures === null) return null;
    for (let capture = 0; capture < matcher.names.length; capture += 1) {
      parameters.push({
        value: captures[capture]!,
        maskName: matcher.names[capture]!,
      });
    }
  }
  return parameters;
}
