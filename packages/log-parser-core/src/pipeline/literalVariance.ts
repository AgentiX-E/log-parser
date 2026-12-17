/**
 * A position a cluster's members contradict is not a claim the template may keep.
 *
 * Drain groups by similarity, so a line may join a cluster whose template reads a
 * position differently. The member is accepted at insert time and then refused by the
 * template it joined: `match()` answers `null` for a line the pipeline had already
 * parsed. On the full Spark log that is 33,947 lines of 16,075,117 — 0.21% of the
 * corpus, all of them members of a cluster whose own template denies them.
 *
 * Two disagreements reach that state, and they need different repairs:
 *
 * 1. **A literal.** The template says `MB`, the member says `GB`; or the template says
 *    `BlockManagerMasterEndpoint:` and the member says
 *    `storage.BlockManagerMasterEndpoint:`. Text two members spell differently is not
 *    text the event keeps, so the whole token becomes `<*>` with the spellings claimed,
 *    which is what lets `specialize` render each line's own text.
 * 2. **A placeholder name.** The template says `<IP>:<NUM>` and the member's own mask
 *    says `<HYPHEN_HOST>:<NUM>`. Both are the same shape — the chain named the same
 *    field two ways — so only the name is wrong, and the replacement keeps the
 *    structure: `<*>:<NUM>`. Nothing is claimed there: a line's own rendering is a mask
 *    token, and writing one into an answer is the chain's spelling, not the line's.
 *
 * Evidence arrives one line at a time and arrives *late*: the spelling that contradicts
 * a template is usually the one that shows up after ten thousand lines that agreed. A
 * window of the first thirty-two members is exactly the sample that cannot contain it —
 * which is why the defect survived every stage that reads remembered members. So the
 * ledger accumulates counts for the whole run instead, bounded by the quorum itself: a
 * position that reaches it is decided and stops being counted.
 */

/** An angle-bracketed run inside a token: `uid=<NUM>`, `tag="<*>"`, `bytes<*>sent`. */
const PLACEHOLDER_SOURCE = String.raw`<[^<>\s]+>`;

/** Global form, for `replace`. A `g` regex carries `lastIndex`, so it is never `test`ed. */
const PLACEHOLDER_SPAN = new RegExp(PLACEHOLDER_SOURCE, 'g');

/** Stateless form, for `test`. */
const PLACEHOLDER_TEST = new RegExp(PLACEHOLDER_SOURCE);

/** Split a token into literal and placeholder parts, keeping the separators. */
const PARTS = /(<[^<>\s]+>)/;

/** Placeholder written for a position that is read as a value. */
export const WILDCARD_TOKEN = '<*>';

/** What a variance reading needs to know. */
export interface VarianceOptions {
  /**
   * How many members must read a position differently before the template stops claiming it.
   *
   * Two, because the defect this exists for is a *second* spelling joining a cluster: one
   * is a line that may be corrupt, two are a field. A larger quorum leaves the minority
   * refused, which is the failure being repaired.
   */
  readonly quorum?: number;
  /** Most distinct spellings to carry per widened position when claiming it. */
  readonly maxValues?: number;
}

/** One position the members contradict, and the token that replaces it. */
export interface Divergence {
  readonly position: number;
  /** The replacement token: `<*>` for a literal, or the same shape with `<*>` names. */
  readonly token: string;
  /** True when the whole token becomes a value, which is what the claim renders. */
  readonly literal: boolean;
  /** Spellings seen at the position, template's own first — claimed when `literal`. */
  readonly values: readonly string[];
}

/** The shape of a token: every placeholder run replaced by one wildcard. */
export function skeleton(token: string): string {
  return token.replace(PLACEHOLDER_SPAN, WILDCARD_TOKEN);
}

/**
 * The template token with every placeholder *name* the members disagree with read as a
 * value, and every literal left where it is.
 *
 * Returns `null` when the tokens are not the same shape, because then the disagreement is
 * structural and belongs to a different rule.
 */
export function mergeNames(template: string, members: readonly string[]): string | null {
  const shape = skeleton(template);
  if (members.some((member) => skeleton(member) !== shape)) return null;

  const parts = template.split(PARTS);
  const memberParts = members.map((member) => member.split(PARTS));
  const out: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (!PLACEHOLDER_TEST.test(part)) {
      out.push(part);
      continue;
    }
    const agreed = memberParts.every((entry) => entry[index] === part);
    out.push(agreed ? part : WILDCARD_TOKEN);
  }
  return out.join('');
}

/** What one position has seen so far. */
interface Column {
  /** How many members read this position differently from the template. */
  dissent: number;
  /** The spellings, template's own first (unless capped to one, then the dissent), capped at `maxValues`. */
  readonly values: string[];
}

/**
 * One cluster's divergence evidence, accumulated over the whole run.
 *
 * `observe` is the hot path and does no allocation for a member that agrees with the
 * template, which is the overwhelming majority.
 */
export class VarianceLedger {
  private readonly options: Required<VarianceOptions>;
  private current: readonly string[];
  private readonly columns = new Map<number, Column>();

  constructor(template: readonly string[], options: VarianceOptions = {}) {
    this.options = { quorum: options.quorum ?? 2, maxValues: options.maxValues ?? 8 };
    if (this.options.quorum < 1) throw new Error('quorum must be at least 1');
    if (this.options.maxValues < 1) throw new Error('maxValues must be at least 1');
    this.current = [...template];
  }

  /** The template as this ledger currently reads it. */
  get template(): readonly string[] {
    return this.current;
  }

  /**
   * Record one member. Returns true when the member disagreed, which is the only case in
   * which a caller has anything new to look at.
   */
  observe(tokens: readonly string[]): boolean {
    if (tokens.length !== this.current.length) return false;
    let disagreed = false;
    for (let position = 0; position < tokens.length; position += 1) {
      const expected = this.current[position]!;
      const seen = tokens[position]!;
      if (seen === expected) continue;
      // A member that agrees in shape but not in name is the same field under a second
      // mask. A member that disagrees in shape is a value where the template wrote text.
      const column = this.columns.get(position);
      if (column === undefined) {
        // With room for only one spelling, keep the dissent: the template's own
        // spelling is already known, and dropping the only other reading made
        // `mergeNames` see unanimous agreement and return the template unchanged.
        this.columns.set(position, {
          dissent: 1,
          values:
            this.options.maxValues === 1
              ? [seen]
              : [expected, seen].slice(0, this.options.maxValues),
        });
      } else {
        column.dissent += 1;
        if (column.values.length < this.options.maxValues && !column.values.includes(seen)) {
          column.values.push(seen);
        }
      }
      disagreed = true;
    }
    return disagreed;
  }

  /** Every position that has reached the quorum, in position order. */
  settled(): Divergence[] {
    const found: Divergence[] = [];
    for (const position of [...this.columns.keys()].sort((a, b) => a - b)) {
      const column = this.columns.get(position)!;
      if (column.dissent < this.options.quorum) continue;
      const expected = this.current[position]!;
      if (!PLACEHOLDER_TEST.test(expected)) {
        found.push({
          position,
          token: WILDCARD_TOKEN,
          literal: true,
          values: column.values,
        });
        continue;
      }
      // A bare placeholder is already a value and admits whatever the member holds there,
      // so a member whose token has a different shape does not contradict it. Only a token
      // that carries *literal text of its own* can.
      if (skeleton(expected) === WILDCARD_TOKEN) continue;
      // `values` always begins with the template's own spelling: `observe` seeds it that
      // way and the cap can only drop spellings that arrived later.
      const merged = mergeNames(expected, column.values);
      if (merged === null) {
        // A framed token whose *frame* differs — `omsad32[<NUM>]:` against `foo[<NUM>]:` —
        // is a value wearing two names, so the whole token is the value.
        found.push({ position, token: WILDCARD_TOKEN, literal: true, values: column.values });
        continue;
      }
      found.push({ position, token: merged, literal: false, values: [] });
    }
    return found;
  }

  /**
   * Install a rewritten template and forget the positions it decided.
   *
   * The counts for the *other* positions survive: they were collected against the same
   * text, and dropping them would make a second divergence wait for a quorum it had
   * already reached.
   */
  adopt(template: readonly string[], positions: readonly number[]): void {
    this.current = [...template];
    for (const position of positions) this.columns.delete(position);
  }

  /**
   * The accumulator as plain JSON, so a restored pipeline keeps waiting for the
   * same quorum it had already reached.
   *
   * Without this, a restarted service forgot every dissent it had counted: a
   * position one member away from its quorum needed fresh evidence, and a template
   * that had already settled a divergence waited for a second spelling again. The
   * continuation diverged from an uninterrupted run on every corpus that reaches
   * a quorum mid-stream.
   */
  toJSON(): VarianceLedgerState {
    return {
      current: [...this.current],
      quorum: this.options.quorum,
      maxValues: this.options.maxValues,
      columns: [...this.columns.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([position, column]) => [
          position,
          { dissent: column.dissent, values: [...column.values] },
        ]),
    };
  }

  /**
   * Rebuild a ledger from {@link toJSON} output, or return `null` when the value is
   * not a well-formed ledger (an old or hand-edited snapshot never throws here).
   */
  static fromJSON(value: unknown): VarianceLedger | null {
    if (!isRecord(value)) return null;
    const current = value.current;
    const quorum = value.quorum;
    const maxValues = value.maxValues;
    const columns = value.columns;
    if (!isStringArray(current)) return null;
    if (!isPositiveInteger(quorum) || !isPositiveInteger(maxValues)) return null;
    if (!Array.isArray(columns)) return null;

    const parsed: Array<[number, { dissent: number; values: string[] }]> = [];
    for (const item of columns) {
      if (!Array.isArray(item) || item.length !== 2) return null;
      const [position, column] = item as [unknown, unknown];
      if (!Number.isInteger(position) || (position as number) < 0) return null;
      if ((position as number) >= current.length) return null;
      if (!isRecord(column)) return null;
      const dissent = column.dissent;
      const values = column.values;
      if (!isPositiveInteger(dissent) || !isStringArray(values) || values.length === 0) {
        return null;
      }
      parsed.push([position as number, { dissent, values: values.slice(0, maxValues) }]);
    }

    const ledger = new VarianceLedger(current, { quorum, maxValues });
    for (const [position, column] of parsed) {
      ledger.columns.set(position, { dissent: column.dissent, values: column.values });
    }
    return ledger;
  }
}

/** JSON form of one cluster's divergence evidence. */
export interface VarianceLedgerState {
  readonly current: readonly string[];
  readonly quorum: number;
  readonly maxValues: number;
  readonly columns: ReadonlyArray<
    readonly [number, { readonly dissent: number; readonly values: readonly string[] }]
  >;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** The template with every named position replaced. */
export function widened(
  template: readonly string[],
  positions: readonly number[],
  replacements?: ReadonlyMap<number, string>,
): string[] {
  const out = [...template];
  for (const position of positions) {
    if (position < 0 || position >= out.length) continue;
    out[position] = replacements?.get(position) ?? WILDCARD_TOKEN;
  }
  return out;
}

/**
 * One-shot reading of a fixed set of members.
 *
 * The ledger is what a pipeline uses, because evidence arrives over time. This is the
 * same rule over a list, for callers that already hold one — tests, and a diagnosis tool
 * reading a batch.
 */
export function divergences(
  template: readonly string[],
  members: readonly (readonly string[])[],
  options: VarianceOptions = {},
): Divergence[] {
  const ledger = new VarianceLedger(template, options);
  for (const member of members) ledger.observe(member);
  return ledger.settled();
}
