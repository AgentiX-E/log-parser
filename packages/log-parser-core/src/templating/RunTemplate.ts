/**
 * The run placeholder: a wildcard over a *span* of tokens.
 *
 * A Drain template has one token per position, so an event that the annotation writes
 * with one greedy wildcard is split into one cluster per rendered width. Proxifier's
 * close event is the clean case: `0 bytes sent,` and `1,024 bytes (1 KB) sent,` are the
 * same field, and the annotation's `<*> <*>,` covers both. No fixed-width template can.
 *
 * `<+>` is the token that can: it stands for a contiguous run of whitespace tokens, so a
 * template may be *narrower* than the lines it admits. Three rules keep it honest:
 *
 * 1. **It renders as `<*>`.** The abstract form is what scoring, identity and aggregation
 *    read, and the annotation has no notation for "a wildcard over several tokens" — it
 *    writes `<*>`. So `bytes <+> sent` collapses to `bytes <*> sent`, which is a string
 *    the annotation contains.
 * 2. **It compiles to its minimum elsewhere.** `PlaceholderLexicon` registers `+` with
 *    the pattern `\S+`, so every regex-based gate (`selectAdoptionTargets`,
 *    `collidesWithEvent`, `ShapeMemory`) reads a run as *one* token. A gate that
 *    under-reads a template refuses to write where it should, which is the safe
 *    direction; over-reading would let a run claim a sibling event.
 * 3. **Matching is a partition search, not a regex.** `\S+(?:\s+\S+)*` followed by a
 *    literal is the textbook catastrophic-backtracking shape, and this project already
 *    paid for one of those (see `PostProcessor`). {@link RunTemplate.matches} walks the
 *    template against the line's own tokens with memoisation instead, and every
 *    non-run token is compiled once into an anchored per-token pattern.
 *
 * The class is only ever constructed from a template `SpanCollapse` derived, never from a
 * model answer — a model that invented `<+>` would be making a claim about several tokens
 * at once.
 *
 * ## The run may be empty, and that is not a detail
 *
 * The licence derives a template from the *widest* cluster and rewrites the widths around
 * it, so the reference that named the event carries no token where the run sits:
 *
 * ```text
 * reference  proxy:5070 close, 0 bytes sent, …
 * template   <*>:<*> close, <*> bytes <+> sent, …
 * ```
 *
 * A run that demanded one token would refuse the reference's own lines, and refusing them
 * is not a conservative choice here — it is the defect. The reference is the cluster that
 * holds most of the event's lines, so a template that excludes it re-splits the group it
 * was built to join: measured on Proxifier, one-or-more admitted 303 of the 947 lines and
 * grouping accuracy stayed at 3.9%. Zero-or-more admits all 947.
 *
 * The concern that licenses the empty reading is that an absent field *is* a rendering of
 * the same event — `0 bytes sent,` is what the field looks like when there is nothing to
 * report — while the anchors that remain (`bytes`, `sent,`) are literals the licence has
 * already required both clusters to share.
 */

import type { PlaceholderLexicon } from './PlaceholderLexicon.js';
import { DEFAULT_PLACEHOLDER_LEXICON } from './PlaceholderLexicon.js';
import { escapeRegExp } from './TemplateRegex.js';

/** The run placeholder. A contiguous run of tokens, possibly empty. */
export const RUN_TOKEN = '<+>';

/** An angle-bracketed run with no whitespace, wherever it sits in a token. */
const PLACEHOLDER_SPLIT = /(<[^<>\s]+>)/;

/** True when the token is a run placeholder. */
export function isRunToken(token: string): boolean {
  return token === RUN_TOKEN;
}

/** True when the template contains at least one run placeholder. */
export function hasRunToken(template: string): boolean {
  return template.split(' ').some((token) => token === RUN_TOKEN);
}

/** How many run placeholders a template carries. */
export function countRunTokens(template: string): number {
  return template.split(' ').filter((token) => token === RUN_TOKEN).length;
}

/**
 * Compile one template token into an anchored pattern.
 *
 * A token may carry placeholders inside it — `<*>:<*>`, `uid=<NUM>`, `bytes<*>sent` — and
 * comparing those as literal text is how a template stops matching the line that built
 * it. Each placeholder span becomes its type pattern, everything else is escaped text.
 */
function compileToken(token: string, lexicon: PlaceholderLexicon): RegExp {
  const segments = token.split(PLACEHOLDER_SPLIT);
  const parts: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (segment.length === 0) continue;
    if (index % 2 === 1) {
      const name = segment.slice(1, -1);
      if (name === '*' || lexicon.has(name)) {
        parts.push(`(?:${lexicon.patternFor(name)})`);
        continue;
      }
    }
    parts.push(escapeRegExp(segment));
  }
  return new RegExp(`^(?:${parts.join('')})$`);
}

/**
 * A template whose wildcards may cover spans.
 *
 * Immutable: the token list and its compiled patterns are fixed at construction, because
 * every consumer caches the compiled form and a mutable template would silently
 * invalidate those caches.
 */
export class RunTemplate {
  /** The template as written, whitespace normalised. */
  readonly template: string;
  /** Template tokens. */
  readonly tokens: readonly string[];
  /** Per-token matcher, or `null` for the run placeholder. */
  private readonly patterns: ReadonlyArray<RegExp | null>;

  constructor(template: string, options: { readonly lexicon?: PlaceholderLexicon } = {}) {
    const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.template = template.trim().replace(/\s+/g, ' ');
    this.tokens = this.template.length === 0 ? [] : this.template.split(' ');
    this.patterns = this.tokens.map((token) =>
      token === RUN_TOKEN ? null : compileToken(token, lexicon),
    );
  }

  /** Number of run placeholders. */
  get runs(): number {
    return this.patterns.filter((pattern) => pattern === null).length;
  }

  /**
   * Does this template admit the line?
   *
   * `text` is the line as the data plane normalises it — one space-separated token
   * stream. A literal must equal its token; a placeholder accepts one token and still
   * validates its own type; a run accepts a contiguous stretch of them, empty included.
   */
  matches(text: string): boolean {
    const trimmed = text.trim();
    const line = trimmed.length === 0 ? [] : trimmed.split(/\s+/);
    const failed = new Set<string>();

    const walk = (t: number, l: number): boolean => {
      if (t === this.tokens.length) return l === line.length;
      const key = `${t}:${l}`;
      if (failed.has(key)) return false;

      const pattern = this.patterns[t]!;
      if (pattern === null) {
        // Zero or more. Empty is the reference width — see the file header: the cluster
        // that named the event is exactly the one whose rendering the run must cover.
        for (let end = l; end <= line.length; end += 1) {
          if (walk(t + 1, end)) return true;
        }
        failed.add(key);
        return false;
      }

      if (l >= line.length || !pattern.test(line[l]!) || !walk(t + 1, l + 1)) {
        failed.add(key);
        return false;
      }
      return true;
    };

    return walk(0, 0);
  }
}
