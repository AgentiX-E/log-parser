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
import { escapeRegExp } from './escape.js';

/** The run placeholder. A contiguous run of tokens, possibly empty. */
export const RUN_TOKEN = '<+>';

/** An angle-bracketed run with no whitespace, wherever it sits in a token. */
const PLACEHOLDER_SPLIT = /(<[^<>\s]+>)/;

/** A run token, with whatever literal text sits on either side of it. */
const RUN_FRAME = /^([\s\S]*)<\+>([\s\S]*)$/;

/** The literal text a run carries, taken from the token it absorbed. */
export interface RunFrame {
  /** Text the absorbed span must begin with. */
  readonly prefix: string;
  /** Text the absorbed span must end with. */
  readonly suffix: string;
}

/**
 * The frame around a run token, or `null` when the token holds no run.
 *
 * A run absorbs whole tokens, and a token is not the unit the annotation writes: the
 * punctuation around a value belongs to whatever sits beside it. Spark writes
 * `(estimated size 5.2 KB, free 5.2 KB)`, and the annotation's wildcard covers `5.2 KB`
 * *and* keeps the comma — `<*>,`. A bare run would drop that comma and turn a correct
 * reading into a wrong string, so the run carries the frame of the token it absorbed.
 */
export function runFrameOf(token: string): RunFrame | null {
  const match = RUN_FRAME.exec(token);
  if (match === null) return null;
  const [, prefix, suffix] = match;
  // A frame is literal text beside the placeholder, never part of another angle-bracketed
  // name: `<*<+>>` is one malformed placeholder, not a run with `<*` in front of it.
  if (prefix!.includes('<') || suffix!.includes('>')) return null;
  return { prefix: prefix!, suffix: suffix! };
}

/** True when the token is a run placeholder. */
export function isRunToken(token: string): boolean {
  return token === RUN_TOKEN;
}

/** True when the template contains at least one run placeholder, framed or bare. */
export function hasRunToken(template: string): boolean {
  return template.split(' ').some((token) => runFrameOf(token) !== null);
}

/** How many run placeholders a template carries. */
export function countRunTokens(template: string): number {
  return template.split(' ').filter((token) => runFrameOf(token) !== null).length;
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
  /** Per-token matcher: a `RegExp` for a literal or placeholder, the frame for a run. */
  private readonly patterns: ReadonlyArray<RegExp | RunFrame>;

  constructor(template: string, options: { readonly lexicon?: PlaceholderLexicon } = {}) {
    const lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.template = template.trim().replace(/\s+/g, ' ');
    this.tokens = this.template.length === 0 ? [] : this.template.split(' ');
    this.patterns = this.tokens.map((token) => runFrameOf(token) ?? compileToken(token, lexicon));
  }

  /** Number of run placeholders. */
  get runs(): number {
    return this.patterns.filter((pattern) => !(pattern instanceof RegExp)).length;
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
      if (!(pattern instanceof RegExp)) {
        // Zero or more. Empty is the reference width — see the file header: the cluster
        // that named the event is exactly the one whose rendering the run must cover.
        // A framed run additionally requires the span it absorbs to carry the frame, so
        // `<+>,` needs at least one token and its last character must be a comma.
        for (let end = l; end <= line.length; end += 1) {
          const span = line.slice(l, end).join(' ');
          if (!span.startsWith(pattern.prefix) || !span.endsWith(pattern.suffix)) continue;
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
