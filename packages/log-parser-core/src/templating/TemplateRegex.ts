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
 */

/** Result of matching a log line against a template. */
export type MatchTier = 'strict' | 'loose' | 'none';

/** Accepted placeholder categories. Mirrors {@link VariableCategory} plus `*`. */
export type PlaceholderCategory =
  'IP' | 'NUM' | 'HEX' | 'PATH' | 'UUID' | 'EMAIL' | 'TIMESTAMP' | 'HOSTNAME' | 'URL' | '*';

const CATEGORY_PATTERNS: Readonly<Record<PlaceholderCategory, string>> = {
  IP: String.raw`(?:\d{1,3}\.){3}\d{1,3}`,
  NUM: String.raw`[+-]?(?:\d+(?:[.,]\d+)*|\.\d+)`,
  HEX: String.raw`(?:0x)?[0-9a-fA-F]{4,}(?::[0-9a-fA-F]+)*`,
  PATH: String.raw`(?:\/|[A-Za-z]:[\\/])[^\s<>]*`,
  UUID: String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`,
  EMAIL: String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
  TIMESTAMP: String.raw`\d{4}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?`,
  HOSTNAME: String.raw`(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}`,
  URL: String.raw`[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>]+`,
  '*': String.raw`\S+`,
};

const SET_PATTERN = String.raw`\S+`;

const PLACEHOLDER_SPLIT = /(<[A-Za-z_*][A-Za-z0-9_*]*>)/;

/** Escape a literal string for use inside a RegExp. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a template string into strict/loose matchers.
 *
 * Whitespace between template tokens is treated as "one or more spaces" so that
 * padded logs still match; everything else is literal.
 */
export class TemplateRegex {
  /** The normalized template this matcher was compiled from. */
  readonly template: string;
  /** Placeholder names in template order (empty string for literals). */
  readonly placeholders: readonly string[];
  private readonly strictRe: RegExp;
  private readonly looseRe: RegExp;

  constructor(template: string) {
    this.template = template.trim().replace(/\s+/g, ' ');
    const placeholders: string[] = [];
    const strictParts: string[] = [];
    const looseParts: string[] = [];

    const segments = this.template.split(PLACEHOLDER_SPLIT);
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      if (segment.length === 0) continue;

      if (i % 2 === 1) {
        const name = segment.slice(1, -1);
        placeholders.push(name);
        const pattern = CATEGORY_PATTERNS[name as PlaceholderCategory] ?? SET_PATTERN;
        strictParts.push(`(?:${pattern})`);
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
      const escaped = escapeRegExp(literal).replace(/\\ /g, String.raw`\s+`);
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
