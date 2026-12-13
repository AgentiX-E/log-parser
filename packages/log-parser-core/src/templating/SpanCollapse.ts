/**
 * Span collapse: one event, several rendered widths, one template.
 *
 * Drain groups by similarity over a *fixed-width* token vector, so an event whose
 * annotation uses a greedy wildcard is split once per rendered width. Proxifier is the
 * canonical case and it is not subtle — 947 of 2,000 lines are one event:
 *
 * ```text
 * proxy:5070 close, 0 bytes sent, 0 bytes received, lifetime 00:01
 * proxy:5070 close, 1,190 bytes (1.16 KB) sent, 1,671 bytes (1.63 KB) received, lifetime 00:02
 * → <*> close, <*> <*>, <*> <*>, lifetime <*>
 * ```
 *
 * Nine clusters, one event. Grouping accuracy on that corpus is 3.9% because of it, and
 * the metric reads the *partition*, so the mistake is visible without any string
 * agreeing with the annotation.
 *
 * ## What licenses a merge
 *
 * The hard part is not merging — it is refusing. "The same field rendered at another
 * width" and "a different event" are both "some tokens here, different tokens there", and
 * every rule that looks only at token shape has been measured losing more than it wins.
 * This module therefore requires four things at once, each of which was paid for:
 *
 * | Gate | Refuses | Cost of not having it |
 * |------|---------|-----------------------|
 * | Anchors: ≥3 tokens agree | unrelated templates that happen to share a prefix | — |
 * | No added or removed **word** | `… : <*> <*> <*>` against `… : Permission denied` | BGL −1.0pp FTA |
 * | Same frame for a same-width swap | `<*>:<*>` against `<*>` (a colon disappears) | Proxifier −0.9pp PA |
 * | A family of **3+** clusters | one pair that differs by an optional parenthetical | Linux −1.4pp FTA |
 * | A run absorbs ≤3 tokens | a span wide enough to reach the next sentence | BGL −1.0pp FTA |
 *
 * The width gate has one exemption, and it is not a threshold: a span that holds **nothing
 * but values** is a list, and a list has no length the annotation respects. HDFS writes
 * `to delete blk_1` on one line and `to delete blk_1 … blk_99` on another, and both are
 * `to delete <*>` — with no word in the span there is nothing the ceiling protects. Worth
 * FTA 80.17 → 80.59 with fifteen corpora bit-identical (HDFS 93.3 → 100.0).
 *
 * A gap that opens with a word is a field, not a rendering: absorbing `user=<*>` after
 * `rhost=<*>` fuses two annotated events, and before that rule OpenSSH lost 31.7pp of
 * grouping. A same-width swap is only allowed when both sides are values *and* keep the
 * same literal frame, because `<*>` and `<*>:<*>` are both values but not the same claim.
 * A single pair is not a family: `PCI: Probing PCI hardware` and `… (bus <*>)` differ by an
 * optional parenthetical exactly like Proxifier's `(1.16 KB)` does, and Linux annotates
 * them as two events.
 *
 * ## Coverage
 *
 * A cluster the licence cannot reach may still be *covered* by the template the group
 * built, and this module then adopts it — the same rule the pipeline applies to a model
 * answer: a template is written where its own lines prove it. Proxifier needs it once:
 * one of the 947 lines spells its host in upper case, which `HOSTNAME` refuses by design
 * (upper case is what keeps `java.lang.String` literal), so that line's cluster can never
 * be part of the family — and without adoption the group is 946 of 947, which scores zero
 * grouping for all 947.
 *
 * ## What it does not do
 *
 * It does not rewrite Drain's clusters. A run template is narrower than its lines, so
 * `retemplate` cannot hold it (the tree is keyed by token count); the pipeline registers
 * it in template memory and aliases the group onto one event id instead.
 */

import { alignTokens } from './Alignment.js';
import { RUN_TOKEN, RunTemplate } from './RunTemplate.js';

/** One cluster as this module needs to see it. */
export interface ClusterShape {
  /** Cluster id. */
  readonly clusterId: number;
  /** Abstract template tokens (`<NUM>` and `<IP>` both read as `<*>`). */
  readonly tokens: readonly string[];
  /** Number of lines the cluster holds. */
  readonly size: number;
  /**
   * A bounded sample of member lines, already normalised to one space-separated token
   * stream. Used to test whether a proposal covers a cluster, never to derive one.
   */
  readonly lines: readonly string[];
}

/** How strict the licence is. Every default is the value that was measured. */
export interface CollapseOptions {
  /** Tokens two templates must agree on before they may be one event. */
  readonly minAnchors?: number;
  /** Longest span, in tokens, one side may absorb. */
  readonly maxRun?: number;
  /** Bare words a collapsed span may contain outside a parenthesised group. */
  readonly maxWords?: number;
  /** Clusters a family needs before it counts as a rendering (not a coincidence). */
  readonly minFamily?: number;
  /**
   * Whether a span of values only may exceed {@link CollapseOptions.maxRun}.
   *
   * A list has no length the annotation respects: HDFS queues `to delete blk_1` on one
   * line and ninety-nine blocks on another, and both are `to delete <*>`. The run ceiling
   * exists to stop a *word* being absorbed across an unbounded distance — with no word in
   * the span there is nothing for it to protect.
   */
  readonly unboundedValueRun?: boolean;
}

/** One merged event. */
export interface CollapseGroup {
  /** The template every member is rewritten to. */
  readonly template: string;
  /** Clusters the licence merged. */
  readonly clusterIds: readonly number[];
  /** Clusters only the template's coverage reached. */
  readonly adopted: readonly number[];
}

const DEFAULTS = {
  minAnchors: 3,
  maxRun: 3,
  maxWords: 1,
  minFamily: 3,
  unboundedValueRun: true,
} as const;

/** A placeholder this project's vocabulary knows: `<*>`, `<NUM>`, `<BLOCK_ID>`. */
const KNOWN_PLACEHOLDER = /<(?:\*|[A-Z][A-Z0-9_]*)>/;

const isValue = (token: string): boolean => KNOWN_PLACEHOLDER.test(token);

/** Literal characters a token keeps outside its placeholders: `<*>:<*>` keeps `:`. */
function frameOf(token: string): string {
  const parts = token.split(KNOWN_PLACEHOLDER);
  return parts.join('');
}

/** Tokens in a span that are words — the thing a merge must never add or remove. */
function wordsIn(span: readonly string[]): string[] {
  return span.filter((token) => !isValue(token) && /[A-Za-z]/.test(token));
}

/** True when a span is one parenthesised group: `(`, … ,`)`. */
function bracketed(span: readonly string[]): boolean {
  const text = span.join(' ');
  return text.startsWith('(') && text.endsWith(')');
}

/** One region of a member that the reference must absorb. */
interface Span {
  readonly start: number;
  readonly end: number;
  /** 1 for a wildcard, more for a run. */
  readonly width: number;
  /**
   * Whether the span holds nothing but values — a list.
   *
   * A list is the only span whose boundary is not a decision: nothing separates its tokens
   * from the value beside them, so the run may take that value in (HDFS's `to delete`).
   * A span with wording in it keeps its own boundaries, because the wording is the anchor
   * the merge was licensed on.
   */
  readonly values?: boolean;
}

/**
 * The regions a member needs collapsed against a reference, or `null` when the licence
 * refuses the pair.
 */
function evidence(
  reference: readonly string[],
  member: readonly string[],
  options: Required<CollapseOptions>,
): Span[] | null {
  const { gaps, matched } = alignTokens(reference, member);
  // A gap only means something against anchors. Two templates with nothing in common can
  // be aligned by any number of gaps, and merging those is not a mechanism.
  if (matched < options.minAnchors) return null;

  const spans: Span[] = [];
  for (const gap of gaps) {
    const spanReference = reference.slice(gap.leftStart, gap.leftEnd);
    const spanMember = member.slice(gap.rightStart, gap.rightEnd);

    // At least one side of a gap is non-empty by construction, so the wider side exists.
    const wider = spanReference.length >= spanMember.length ? spanReference : spanMember;
    // A span that opens with a word is a field, not a rendering.
    if (/^[A-Za-z0-9]/.test(wider.join(' ')) && !bracketed(wider)) return null;

    if (spanReference.length <= 1 && spanMember.length <= 1) {
      // Same width: this is a wildcard, not a run. Only a value may become a value, and
      // only when the literal frame survives — otherwise `<*>` replaces `<*>:<*>` and the
      // colon the event keeps is gone.
      if (spanReference.length !== 1 || spanMember.length !== 1) return null;
      if (!isValue(spanReference[0]!) || !isValue(spanMember[0]!)) return null;
      if (frameOf(spanReference[0]!) !== frameOf(spanMember[0]!)) return null;
      spans.push({ start: gap.leftStart, end: gap.leftEnd, width: 1 });
      continue;
    }

    // A leading gap would make the template start with a wildcard over anything.
    if (gap.leftStart === 0 && gap.rightStart === 0) return null;
    // Words on *either* side: the wider side is often the value run while the other side
    // is the wording that names the event.
    const words =
      (bracketed(spanReference) ? 0 : wordsIn(spanReference).length) +
      (bracketed(spanMember) ? 0 : wordsIn(spanMember).length);
    if (words > options.maxWords) return null;
    // A span that holds nothing but values is a *list*, and a list has no length the
    // annotation respects: HDFS queues `to delete blk_1` on one line and ninety-nine
    // blocks on another, and both are `to delete <*>`. The run ceiling exists to stop a
    // word being absorbed at an unbounded distance, and with no word in the span there is
    // nothing for it to protect. Every other gate still applies.
    const valueRun = words === 0 && wider.every(isValue);
    if (
      !(options.unboundedValueRun && valueRun) &&
      (spanReference.length > options.maxRun || spanMember.length > options.maxRun + 1)
    ) {
      return null;
    }

    spans.push({
      start: gap.leftStart,
      end: gap.leftEnd,
      width: Math.max(spanMember.length, 2),
      values: valueRun,
    });
  }

  return spans.length === 0 ? null : spans;
}

/** A whole-token placeholder with no literal frame — the only token a run may absorb. */
function isBareValue(token: string): boolean {
  return isValue(token) && frameOf(token) === '';
}

/** Options for {@link buildRunTemplate}. */
export interface BuildRunTemplateOptions {
  /** Whether a run absorbs bare values sitting immediately before it. Defaults to true. */
  readonly absorbLeadingValues?: boolean;
}

/** The template a reference and its members share, one placeholder per disputed region. */
export function buildRunTemplate(
  reference: readonly string[],
  members: ReadonlyArray<readonly Span[]>,
  options?: BuildRunTemplateOptions,
): string {
  const all = members.flat();
  // A region that sits inside another is already covered by it.
  const kept = all.filter(
    (span, index) =>
      !all.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.start <= span.start &&
          other.end >= span.end &&
          (other.start !== span.start || other.end !== span.end),
      ),
  );
  const unique = [
    ...new Map(kept.map((span) => [`${span.start}:${span.end}`, span])).values(),
  ].sort((left, right) => left.start - right.start || left.end - right.end);

  // A run that sits beside a value is the same run, one token earlier.
  //
  // The alignment matches the reference's own value against the member's *first* value, so
  // HDFS's `to delete <NUM>` against `to delete <NUM> ×99` leaves the reference's `<NUM>`
  // outside the gap and the template renders `to delete <*> <*>` — two wildcards where the
  // annotation writes one. Nothing separates them: with no literal in between, the two
  // placeholders are one span, and it is a span of values only, which is what the run is.
  //
  // Only a *run* absorbs this way. A same-width wildcard (`width === 1`) is a single field
  // that happens to sit beside another, and merging those is the adjacent-wildcard
  // collapse the corpora price as a loss (macro PA 88.83 → 86.83 when the two are one).
  if (options?.absorbLeadingValues !== false) {
    for (let index = 0; index < unique.length; index += 1) {
      const span = unique[index]!;
      if (span.width <= 1 || span.values !== true) continue;
      let start = span.start;
      let end = span.end;
      while (start > 0 && isBareValue(reference[start - 1]!)) start -= 1;
      // An insertion gap sits *before* the value the reference matched, so the list is on
      // the other side: `to delete |<NUM> ×99` leaves the reference's own `<NUM>` after
      // the gap, and it belongs to the run for the same reason the one before it does.
      while (end < reference.length && isBareValue(reference[end]!)) end += 1;
      if (start !== span.start || end !== span.end) unique[index] = { ...span, start, end };
    }
  }

  const out: string[] = [];
  let cursor = 0;
  for (const span of unique) {
    if (span.start < cursor) continue;
    while (cursor < span.start) out.push(reference[cursor++]!);
    out.push(span.width <= 1 ? '<*>' : RUN_TOKEN);
    cursor = span.end;
  }
  while (cursor < reference.length) out.push(reference[cursor++]!);
  return out.join(' ');
}

/** Literal tokens two templates share, as a multiset intersection size. */
function sharedAnchors(left: readonly string[], right: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const token of left) if (!isValue(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
  let shared = 0;
  for (const token of right) {
    if (isValue(token)) continue;
    const remaining = counts.get(token) ?? 0;
    if (remaining > 0) {
      shared += 1;
      counts.set(token, remaining - 1);
    }
  }
  return shared;
}

/**
 * Find the events the engine split by width.
 *
 * Deterministic and free: no provider, no tokens, and every decision is made from
 * templates the data plane already produced plus the lines it already kept.
 *
 * @param shapes - Clusters of one corpus, in any order.
 * @param options - Licence strictness. Defaults are the measured values.
 * @returns One entry per merged event, largest first. Clusters the licence leaves alone
 *   are simply absent.
 */
export function findCollapseGroups(
  shapes: readonly ClusterShape[],
  options: CollapseOptions = {},
): CollapseGroup[] {
  const resolved: Required<CollapseOptions> = {
    minAnchors: options.minAnchors ?? DEFAULTS.minAnchors,
    maxRun: options.maxRun ?? DEFAULTS.maxRun,
    maxWords: options.maxWords ?? DEFAULTS.maxWords,
    minFamily: options.minFamily ?? DEFAULTS.minFamily,
    unboundedValueRun: options.unboundedValueRun ?? DEFAULTS.unboundedValueRun,
  };

  const usable = shapes.filter((shape) => shape.tokens.length > 0);
  if (usable.length < resolved.minFamily) return [];

  const owner = new Map<number, number>(usable.map((shape) => [shape.clusterId, shape.clusterId]));
  const find = (id: number): number => {
    let root = id;
    while (owner.get(root) !== root) root = owner.get(root)!;
    return root;
  };

  for (let i = 0; i < usable.length; i += 1) {
    for (let j = i + 1; j < usable.length; j += 1) {
      const left = usable[i]!;
      const right = usable[j]!;
      if (find(left.clusterId) === find(right.clusterId)) continue;
      if (
        evidence(left.tokens, right.tokens, resolved) === null &&
        evidence(right.tokens, left.tokens, resolved) === null
      ) {
        continue;
      }
      owner.set(find(right.clusterId), find(left.clusterId));
    }
  }

  const components = new Map<number, ClusterShape[]>();
  for (const shape of usable) {
    const root = find(shape.clusterId);
    const list = components.get(root) ?? [];
    list.push(shape);
    components.set(root, list);
  }

  const groups: CollapseGroup[] = [];
  for (const members of components.values()) {
    // A rendering is recurrent. One pair is a coincidence, and on Linux it is two events.
    if (members.length < resolved.minFamily) continue;

    // Align from the *narrowest* member, not the largest. A template only ever grows: the
    // reference contributes the literals and every other width becomes a run over what it
    // added. Starting from the widest turns each sibling into a deletion, and a deletion
    // longer than the run ceiling — a cluster holding three rendered widths at once — is
    // refused, so the family that most needs collapsing is the one that cannot be.
    // Size still decides *which* cluster names the event; that is the pipeline's job.
    const reference = members.reduce((best, shape) =>
      shape.tokens.length < best.tokens.length ||
      (shape.tokens.length === best.tokens.length &&
        (shape.size > best.size || (shape.size === best.size && shape.clusterId < best.clusterId)))
        ? shape
        : best,
    );

    const spans: Span[][] = [];
    const merged: number[] = [reference.clusterId];
    for (const shape of members) {
      if (shape === reference) continue;
      const forward = evidence(reference.tokens, shape.tokens, resolved);
      if (forward === null) continue;
      spans.push(forward);
      merged.push(shape.clusterId);
    }
    // The component is a family by licence, but the *merge* has to be one too: a member
    // the reference cannot reach leaves a pair, and a pair is the coincidence the floor
    // exists to refuse.
    if (merged.length < resolved.minFamily) continue;

    const template = buildRunTemplate(reference.tokens, spans);
    const runTokens = template.split(' ');
    const compiled = new RunTemplate(template);

    // Coverage: a cluster the licence could not reach, every one of whose lines the
    // template admits, is this event rendered once more. The anchor requirement keeps a
    // broad run from adopting a neighbour.
    const adopted: number[] = [];
    for (const shape of usable) {
      if (merged.includes(shape.clusterId)) continue;
      if (sharedAnchors(runTokens, shape.tokens) < resolved.minAnchors) continue;
      if (shape.lines.length === 0) continue;
      if (!shape.lines.every((line) => compiled.matches(line))) continue;
      adopted.push(shape.clusterId);
    }

    groups.push({ template, clusterIds: merged, adopted });
  }

  return groups.sort((left, right) => right.clusterIds.length - left.clusterIds.length);
}
