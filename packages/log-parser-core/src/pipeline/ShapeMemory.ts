/**
 * Structural recall over the clusters the data plane has already mined.
 *
 * Drain's matcher asks a narrow question at a wildcard position: is the token there a
 * *mask token*? That is exactly right for its own world — a wildcard is a position whose
 * masked values varied — and exactly wrong for a pipeline that masks on purpose. When a
 * masker deliberately leaves a position unmasked (`root`, `LOGIN(uid=<NUM>)`), Drain
 * widens the template to `<*>` and then cannot recognise the lines that widened it: the
 * position holds a literal, the matcher wants a token starting with `<`, and the line
 * that *built* the cluster no longer matches it.
 *
 * Measured on the 16 Loghub-2.0 corpora this cost 33 lines out of 32,000 (31 Android, 2
 * Linux) for which `parse()` returned a template and `match()` returned `null` — a
 * contract contradicting itself, since a consumer that parses in one process and
 * classifies in another gets an answer only one of the two can reproduce.
 *
 * This memory answers the same question the way the template is written: same token
 * count, same literals, and at a placeholder position whatever the template's own type
 * accepts (`<*>` accepts any non-space run, `<NUM>` still only a number). It stores one
 * entry per *event*, not per line, so its size follows cluster count.
 *
 * Three properties are deliberate:
 *
 * 1. **Specific is preferred.** When several templates admit a line, the one with the
 *    fewest placeholders wins, because a template with an extra literal is a claim
 *    about more of the line. The tie is broken by cluster id, which is creation order —
 *    the answer is stable across runs and independent of corpus order.
 * 2. **The bound is a guard, not an order.** A bucket is keyed by token count and first
 *    literal, so a corpus whose lines all begin with a value puts every cluster of that
 *    length in one bucket. {@link ShapeMemoryOptions.maxCandidates} caps the work one
 *    lookup may cost; a hit past the cap is reported as a miss rather than scanned for.
 * 3. **Rebuilds are explicit.** The owner knows when a template changed (a cluster was
 *    created or widened) and passes a revision; a stale index is never consulted.
 */

import type { PlaceholderLexicon } from '../templating/PlaceholderLexicon.js';
import { DEFAULT_PLACEHOLDER_LEXICON } from '../templating/PlaceholderLexicon.js';
import { TemplateRegex } from '../templating/TemplateRegex.js';

/** One cluster's current template, in masked token space. */
export interface Shape {
  readonly clusterId: number;
  readonly tokens: readonly string[];
}

/** A template that admits the line it was asked about. */
export interface ShapeHit {
  readonly clusterId: number;
  readonly template: string;
}

/** Configuration for {@link ShapeMemory}. */
export interface ShapeMemoryOptions {
  /** Placeholder vocabulary of the masking chain that produced the templates. */
  readonly lexicon?: PlaceholderLexicon;
  /** Most candidates one bucket may cost. See the class comment. */
  readonly maxCandidates?: number;
}

/** Default bucket bound. Generous enough for every published corpus. */
const DEFAULT_MAX_CANDIDATES = 64;

/** A bucket entry: the compiled template and what it costs to be wrong. */
interface Indexed {
  readonly clusterId: number;
  readonly template: string;
  readonly regex: TemplateRegex;
  readonly placeholders: number;
}

/**
 * The generic wildcard. A template that starts with a *placeholder* admits a line
 * starting with anything, so it is filed under this key instead of its own token.
 */
const WILDCARD = '*';

/** Bucket key: token count plus the first literal, or the wildcard. */
function bucketKey(length: number, first: string): string {
  return `${length}|${first}`;
}

/** The token width a bucket key was filed under. */
function widthOf(key: string): number {
  return Number(key.slice(0, key.indexOf('|')));
}

/** An angle-bracketed run inside a token: `uid=<NUM>`, `tag="<*>"`, `bytes<*>sent`. */
const ANGLE_RUN = /<[^<>\s]+>/;

/** Structural recall over mined templates. See the file comment. */
export class ShapeMemory {
  private readonly lexicon: PlaceholderLexicon;
  private readonly maxCandidates: number;
  private readonly buckets = new Map<string, Indexed[]>();
  private revision = -1;
  private indexed = 0;

  constructor(options: ShapeMemoryOptions = {}) {
    this.lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  }

  /** How many cluster templates the memory holds. */
  get size(): number {
    return this.indexed;
  }

  /**
   * Bring the index up to date.
   *
   * `shapes` is a thunk, not an array: the owner computes its shapes by walking every
   * cluster, and a repeat of the same revision has to cost nothing — an eager argument
   * would rebuild a 400-cluster array on every line that misses both matchers, which is
   * exactly the workload (`match()` over a corpus) this tier exists to serve.
   */
  refresh(revision: number, shapes: () => readonly Shape[]): void {
    if (revision === this.revision) return;
    this.revision = revision;
    this.buckets.clear();
    this.indexed = 0;

    for (const shape of shapes()) {
      const template = shape.tokens.join(' ');
      if (template.length === 0) continue;
      const regex = new TemplateRegex(template, { lexicon: this.lexicon });
      const key = bucketKey(shape.tokens.length, this.bucketOf(shape.tokens[0]!));
      const entry: Indexed = {
        clusterId: shape.clusterId,
        template,
        regex,
        placeholders: regex.placeholders.filter((name) => name !== '').length,
      };
      const bucket = this.buckets.get(key);
      if (bucket === undefined) this.buckets.set(key, [entry]);
      else bucket.push(entry);
      this.indexed += 1;
    }
  }

  /**
   * The bucket a first token belongs to.
   *
   * Only a token with no placeholder in it is a fact about the line, and even then only
   * the *whole* token: `release:lock=<NUM>,` carries a placeholder, so the line's token
   * there is `release:lock=189667585,` and the two never meet under a literal key. Filing
   * it under the wildcard costs one bucket of work and buys every line of that event.
   */
  private bucketOf(firstToken: string): string {
    return ANGLE_RUN.test(firstToken) ? WILDCARD : firstToken;
  }

  /**
   * The most specific template that admits this text, or `null`.
   *
   * `text` is the line as the data plane would tokenise it *before* masking — one
   * canonical space-separated string, the same shape the templates are written in.
   * Unmasked on purpose: a template's typed placeholder is a claim about the *value*
   * (`<NUM>` says "a number"), so it has to be compared with `0`, not with the mask
   * token `<NUM>` that replaced it. Comparing masked text against a compiled template
   * asks `<NUM>` to equal the literal string `<NUM>`, which is the mistake that made
   * this tier refuse every correct proposal in its first iteration.
   *
   * `masked` is the same line after the chain has run, and it is read for one thing
   * only: which bucket to open. The candidate match still runs against `text`, because
   * a template's placeholder is a claim about the value and never about the mask token.
   */
  recall(text: string, masked?: readonly string[]): ShapeHit | null {
    if (text.length === 0) return null;
    const tokens = text.split(' ');
    const first = tokens[0]!;

    // Two widths, because a mask may *change* the token count. Templates are filed by the
    // width they were mined at — masked — while `text` is the line before masking, and a
    // span mask collapses it: `[Fri Jun 10 11:32:27 2005]` is five tokens unmasked and
    // one (`[<ALPHA_DATE>]`) in the template. Looking only under the unmasked width means
    // the bucket is never found, and the tier answers `null` for a line whose template is
    // sitting one bucket over. Measured on the full Apache error log: 180 such lines.
    const exact: string[] = [bucketKey(tokens.length, this.bucketOf(first))];
    if (masked !== undefined && masked.length > 0) {
      exact.push(bucketKey(masked.length, this.bucketOf(masked[0]!)));
    }
    const keys = [...exact, ...exact.map((key) => bucketKey(widthOf(key), WILDCARD))];

    let best: Indexed | null = null;
    let loose: Indexed | null = null;
    for (const key of keys) {
      const bucket = this.buckets.get(key);
      if (bucket === undefined) continue;
      for (const candidate of bucket.slice(0, this.maxCandidates)) {
        if (candidate.regex.matchStrict(text)) {
          if (best === null || beats(candidate, best)) best = candidate;
          continue;
        }
        // The tier `parse()` already has and `match()` did not: identical structure, one
        // placeholder whose *type* the value does not satisfy. Answering `null` there is
        // the contract contradiction this memory exists for — `parse()` said this line is
        // the event, `match()` said there is no event — and on the full Spark log it was
        // part of what the gate read as 33,947 lines with no template at all.
        if (candidate.regex.matchLoose(text) && (loose === null || beats(candidate, loose))) {
          loose = candidate;
        }
      }
    }
    const answer = best ?? loose;
    return answer === null ? null : { clusterId: answer.clusterId, template: answer.template };
  }
}

/** Total order on candidates: fewer placeholders first, then creation order. */
function beats(candidate: Indexed, incumbent: Indexed): boolean {
  if (candidate.placeholders !== incumbent.placeholders) {
    return candidate.placeholders < incumbent.placeholders;
  }
  return candidate.clusterId < incumbent.clusterId;
}
