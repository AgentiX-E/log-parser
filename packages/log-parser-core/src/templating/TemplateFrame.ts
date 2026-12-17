/**
 * Literal frames around a wildcard.
 *
 * When Drain decides a token position varies, it replaces the **whole token** with
 * `<*>`. That is correct for a bare value (`10.0.0.1`) and wrong for a value that
 * carries fixed text with it:
 *
 * ```text
 * observed     rhost=<IP>            rhost=<HOSTNAME>
 * template     <*>                   ← the `rhost=` frame is gone
 * oracle       rhost=<*>             ← the frame is part of the event
 * ```
 *
 * The loss is not cosmetic. Measured over the 16 Loghub-2.0 corpora (macro, zero
 * tokens) from the parsing-accuracy taxonomy: `over-mask` accounted for 5,300 of
 * 11,739 wrong lines, and the largest single bucket inside it was a wildcard that
 * discarded a literal frame — 819 lines of `[<*>]` in Thunderbird, 496 lines of
 * `rhost=<*>` in OpenSSH, 566 lines of `<*>,` in Windows.
 *
 * Two rules recover the frame, and only when **every** observation agrees on it,
 * because a frame that is not shared is not part of the event:
 *
 * | Rule       | Shape                                  | Example                                    |
 * |------------|----------------------------------------|--------------------------------------------|
 * | key frame  | `name=` or `name:` prefix              | `rhost=<IP>`, `rhost=<HOSTNAME>` → `rhost=<*>` |
 * | skeleton   | same literal segments, any placeholders| `(<IP>)`, `(<HOSTNAME>)` → `(<*>)`         |
 *
 * The key rule also requires the remainder to start at a well-formed placeholder
 * boundary. Without that guard a partially masked token keeps its broken tail —
 * `msgid=<<NUM>.jA9J1UvC004306@eadmin1>` scores a `msgid=` frame and produces
 * `msgid=<*>`, which is not the event; Thunderbird lost 0.6pp to exactly that
 * before the guard existed.
 *
 * A frame is a *proposal*. The caller verifies it against the cluster's own
 * members before writing it back (see `selectAdoptionTargets`), so a frame that
 * any observation contradicts is refused rather than installed.
 */

import { DEFAULT_PLACEHOLDER_LEXICON, type PlaceholderLexicon } from './PlaceholderLexicon.js';

/** `name=` at the start of a token, followed by something. */
const KEY_FRAME = /^([^=\s<]{1,40}=)/;

/** A balanced placeholder at the start of a string: `<IP>`, `<*>`. */
const LEADING_PLACEHOLDER = /^<[A-Za-z_*]+>/;

/**
 * Delimiters that are structure rather than value text.
 *
 * Measured, not assumed: `,` and `;` are the list separators an annotation keeps
 * outside the value, and admitting them is what recovers the Windows package family
 * (+27.9pp PA there, +0.2pp on BGL, every other corpus unchanged). Widening the set
 * to the closing brackets and the colon was measured and rejected — Thunderbird lost
 * 1.1pp GA and 1.0pp FTA because `:` and `]` are part of the value's own shape there,
 * and Proxifier lost 1.6pp FTA on `]`. The rule stays at the one class of character
 * the evidence supports.
 */
const DELIMITERS = new Set([',', ';', '}', '.']);

/** Longest delimiter run a frame will keep: `),` and `].` are common, `...` is not. */
const MAX_DELIMITER_RUN = 4;

/** Any placeholder-shaped span, used to tell a delimiter from a closing bracket. */
const PLACEHOLDER_SPAN = /<[A-Za-z_*]+>/g;

/** A value spelled as one placeholder and nothing else. */
const BARE_PLACEHOLDER = /^<[A-Za-z_*]+>$/;

/** Split a token into literal segments and placeholder markers. */
function segments(token: string, lexicon: PlaceholderLexicon): string[] {
  return token
    .split(/(<[A-Za-z_*]+>)/)
    .filter((part) => part.length > 0)
    .map((part) => (lexicon.isPlaceholderToken(part) ? '<*>' : part));
}

/** True when every placeholder marker in a split is a marker. */
function markerCount(parts: readonly string[]): number {
  return parts.filter((part) => part === '<*>').length;
}

/** Stands in for a filled placeholder when two tokens' physical shapes are compared. */
const VALUE_MARKER = '\u0000';

/**
 * A token's literal skeleton: every filled placeholder replaced by one marker.
 *
 * The question it answers is whether two spellings of a position differ in their
 * *text* or only in how the masking chain wrote the same value down:
 *
 * | pair                            | skeletons        | reading                       |
 * | ------------------------------- | ---------------- | ----------------------------- |
 * | `rhost=<IP>` / `rhost=<HOSTNAME>`| `rhost=\0` …     | one value, two maskings → same |
 * | `(uid=<NUM>)` / `LOGIN(uid=<NUM>)`| `(uid=\0)` / `LOGIN(uid=\0)` | different text → two events |
 * | `rhost=` / `rhost=<IP>`         | `rhost=` / `rhost=\0` | a field carrying no value → two events |
 *
 * Event separation uses it as the *only* test on its outlier path: an outlier is
 * either a different rendering of the same text (keep the cluster together) or
 * different text (a second event), and nothing in a token distinguishes those two
 * cases except the literals around the placeholder.
 *
 * @param token - One template or masked token.
 * @param lexicon - Placeholder vocabulary, so a literal `<init>` is not a marker.
 */
export function literalSkeleton(
  token: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): string {
  return token
    .split(/(<[A-Za-z_*]+>)/)
    .map((part) => (lexicon.isPlaceholderToken(part) ? VALUE_MARKER : part))
    .join('');
}

/**
 * The literal that closes a keyed value, which is `''` when nothing does.
 *
 * @returns the suffix when the remainder is exactly `value + literal`, `''` when the
 *   remainder carries no marker at all, and `null` when the shape is not a key over a
 *   single value.
 */
function keySuffix(remainder: string, lexicon: PlaceholderLexicon): string | null {
  const parts = segments(remainder, lexicon);
  // A value that was never masked has no visible boundary, so its own last character
  // could be structure. `key=0)` is `key=` + `0` + `)`, but nothing in the token says
  // so, and cutting at the key would emit `key=<*>` — a template no line contains.
  // Only a value-ish last character is safe to widen to the end of the token.
  if (markerCount(parts) === 0) return /[A-Za-z0-9]$/u.test(remainder) ? '' : null;
  // A marker that does not open the remainder means the key is not the boundary.
  if (parts[0] !== '<*>') return null;
  const suffix = parts.slice(1).join('');
  // A suffix that holds another marker is the shape of the value rather than a literal
  // after it: `rhost=<IP>.dynamic-<HOSTNAME>` is one value with internal structure, so
  // the frame is the key alone. Keeping nothing is right there and dropping nothing is
  // not: OpenSSH's `rhost=` family is 384 lines.
  return /[<>]/.test(suffix) ? '' : suffix;
}

/**
 * The key frame every observation shares.
 *
 * @returns `name=<*>suffix` when the frame is literal, identical across observations
 *   and followed by a well-formed value; `null` otherwise.
 */
function keyFrame(values: readonly string[], lexicon: PlaceholderLexicon): string | null {
  const head = KEY_FRAME.exec(values[0]!);
  if (head === null) return null;

  const frame = head[1]!;
  let suffix: string | null = null;
  // A member that spells the key and nothing else is an *empty* field, which is a
  // rendering of the value rather than the absence of one. The frame is still the key, but
  // only because some other member puts something after it: `rhost=<IP>` ×490 with one
  // `rhost=` is `rhost=<*>`, while a cluster where every member spells `rhost=` keeps the
  // token as the literal it is. Linux writes both, and its annotation keeps `rhost=<*>`.
  const filled = values.some((value) => value.length > frame.length);

  for (const value of values) {
    const match = KEY_FRAME.exec(value);
    if (match === null || match[1] !== frame) return null;

    const remainder = value.slice(frame.length);
    if (remainder.length === 0) {
      if (!filled) return null;
      continue;
    }
    // `<<NUM>…` is a value whose masking did not close on a boundary. Keeping the
    // key here would produce `msgid=<*>`, a template no oracle contains.
    if (remainder.startsWith('<') && !LEADING_PLACEHOLDER.test(remainder)) return null;

    // The literal after the value belongs to the token, not to the value: `(uid=<NUM>)`
    // is `(uid=` + value + `)`, and returning `(uid=<*>` produced a template no oracle
    // contains and cost Linux 122 lines of PA.
    const tail = keySuffix(remainder, lexicon);
    if (tail === null) return null;
    if (suffix === null) suffix = tail;
    else if (suffix !== tail) {
      // Observations disagree about the literal after the value. A tail carrying word
      // text is part of the value, not a closing literal of the event: Linux mixes
      // `rhost=<IP>` with `rhost=<HEX>.virtua.com.br` and its oracle keeps `rhost=<*>`,
      // so a domain suffix is dropped rather than taking the shared key with it. Two
      // conflicting structural tails — `)` against `]` — share no frame at all.
      const suffixIsText = /[A-Za-z0-9]/.test(suffix);
      const tailIsText = /[A-Za-z0-9]/.test(tail);
      if (suffixIsText && !tailIsText) suffix = tail;
      else if (!suffixIsText && tailIsText) continue;
      else return null;
    }
  }

  return `${frame}<*>${suffix ?? ''}`;
}

/**
 * The literal skeleton every observation shares.
 *
 * Placeholders may differ in name — `<IP>` and `<HOSTNAME>` are the same slot — but
 * the literal segments must be identical, or the frame is not a frame.
 */
function skeleton(values: readonly string[], lexicon: PlaceholderLexicon): string | null {
  const first = segments(values[0]!, lexicon);
  if (first.length < 2) return null;

  // An angle bracket outside a marker is a half-masked value, not a delimiter:
  // `msgid=<<NUM>.jA9J1UvC004306@eadmin1>,` keeps `<` from the unmatched opening
  // bracket, so the "skeleton" is a broken token rather than a frame.
  if (first.some((part) => part !== '<*>' && /[<>]/.test(part))) return null;

  // The frame's own literals, split around its one marker. A member that carries no
  // marker at all is not a counter-example: the masking chain declined the value
  // (`chdir(pwd)` is not a path), yet the frame is still the text around it.
  const marker = first.indexOf('<*>');
  const prefix = first.slice(0, marker).join('');
  const suffix = first.slice(marker + 1).join('');

  for (const value of values) {
    const parts = segments(value, lexicon);
    if (parts.length === first.length && markerCount(parts) === markerCount(first)) {
      let same = true;
      for (let index = 0; index < parts.length; index++) {
        if (parts[index] !== first[index]) {
          same = false;
          break;
        }
      }
      if (same) continue;
    }
    // One unmasked value inside the frame: `chdir(pwd)` against `chdir(<PATH>)`. BGL
    // writes both spellings of one event, and refusing the pair left
    // `ciod: LOGIN <*> failed` — a template that drops `chdir(`, which the annotation
    // keeps. Two conditions keep the licence from swallowing real counter-examples: the
    // middle must be non-empty (a value that *is* the frame's literals carries nothing),
    // and it must not be a bare placeholder word — `a<init>b` has the frame's `a` and
    // `b`, but `<init>` is literal text the lexicon deliberately protects, so admitting
    // it would turn a word into a placeholder. A middle with *structure* is admitted and
    // must be: the masking chain does not always write a value as one span, and
    // `chdir(<PATH>//<NUM>.<NUM>.<NUM>-<NUM>…` is still one value inside the frame.
    const middle = value.slice(prefix.length, value.length - suffix.length);
    if (
      value.length > prefix.length + suffix.length &&
      value.startsWith(prefix) &&
      value.endsWith(suffix) &&
      !BARE_PLACEHOLDER.test(middle)
    ) {
      continue;
    }
    return null;
  }

  // One variable with a frame, not a frame around several: `<*>,` and `(<*>)` are a
  // delimiter wrapped around one value, while `<*>:<*>` is the *shape* of a value —
  // which is exactly what a wildcard exists to absorb. Keeping the latter made
  // Proxifier's `lifetime <*>:<*>` describe something the oracle calls `<*>` and cost
  // 1.5pp FTA there, while the single-marker frames gained 28.3pp PA on Thunderbird.
  return markerCount(first) === 1 ? first.join('') : null;
}

/**
 * Bracket pairs whose opening character says where the value inside stops.
 *
 * Only pairs. A one-sided delimiter is the shape three measurements rejected — a
 * trailing `:` or `]` is part of the value's own text on Thunderbird and Proxifier — and
 * a pair is a different claim: `[LNKA]` and `[LNKB]` agree on both ends and disagree only
 * inside them, so the ends are the event's text and the inside is the value.
 */
const BRACKET_PAIRS: ReadonlyMap<string, string> = new Map([
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ["'", "'"],
  ['"', '"'],
]);

/**
 * A bracket pair every observation shares around a value no marker isolated.
 *
 * The masking chain reads one line at a time, so it cannot know that the text between two
 * brackets varies — Thunderbird's `[LNKA]` carries neither a digit nor an underscore for
 * `BRACKET_ID` to claim. The cluster can: disagreement between its own members is what
 * says the inside is a value rather than text.
 */
/**
 * A quoted keyed value: `tag="RILJ_ACK_WL",` → `tag="<*>",`.
 *
 * The quotes are the value's boundary, which is what the key rule above lacks when the
 * value was never masked: `tag="...",` ends with a list comma, so `keySuffix` refuses it
 * and the whole frame — key, quotes and comma — was discarded into `<*>`. The
 * annotation keeps the boundary (`tag="<*>",` on 52 Android lines).
 */
function quotedFrame(values: readonly string[]): string | null {
  const shape = (value: string): readonly [string, string, string] | null => {
    const match = QUOTED_KEY_FRAME.exec(value);
    if (match === null) return null;
    return [match[1]!, match[2]!, match[4]!];
  };
  const first = shape(values[0]!);
  if (first === null) return null;
  for (const value of values) {
    const other = shape(value);
    if (other === null) return null;
    if (other[0] !== first[0] || other[1] !== first[1] || other[2] !== first[2]) return null;
  }
  const [frame, quote, suffix] = first;
  return `${frame}${quote}<*>${quote}${suffix}`;
}

/** `key="value"` or `key='value'`, with optional literal suffix such as `,`. */
const QUOTED_KEY_FRAME = /^([^=\s<]{1,40}=)(["'])(.+?)\2(.*)$/;

function bracketFrame(values: readonly string[]): string | null {
  if (values.length < 2) return null;
  const open = values[0]![0]!;
  const close = BRACKET_PAIRS.get(open);
  if (close === undefined) return null;
  const shortest = values.reduce((min, value) => Math.min(min, value.length), Infinity);
  // An empty pair is a token, not a frame; a value needs one character of its own.
  if (shortest < 3) return null;
  if (!values.every((value) => value.startsWith(open) && value.endsWith(close))) return null;
  return `${open}<*>${close}`;
}

/**
 * Longest run of trailing delimiters every observation shares.
 *
 * The skeleton rule requires the literal segments to be identical, which is right when
 * the frame is a key and too strict when the delimiter sits *after* a value whose own
 * text is unmasked. Windows has a 558-line family
 *
 * ```text
 * observed   package: Package_for_KB3121255~…~6.1.1.0,   ApplicableState: …
 *            package: Microsoft-Hyper-V-…~6.1.1.0,      ApplicableState: …
 * template   package: <*>                                 ← the comma is gone
 * oracle     package: <*>,                                ← the comma is structure
 * ```
 *
 * with 277 distinct identities at that position, so no skeleton can match, yet every
 * one of them ends with the same comma. Punctuation is not value text: a token that
 * ends with the same delimiter for every observation ends with structure, and the
 * delimiter belongs to the template rather than to the value that was widened.
 *
 * The rule is deliberately narrow — punctuation only, at most four characters, and it
 * never keeps a delimiter that closes a placeholder, because the `>` that ends `<IP>`
 * and `<HOSTNAME>` belongs to the marker rather than to the event.
 */
/** Does a prefix carry a literal letter outside any placeholder marker? */
function hasLiteralLetter(prefix: string): boolean {
  let cursor = 0;
  for (const match of prefix.matchAll(PLACEHOLDER_SPAN)) {
    if (/[A-Za-z]/.test(prefix.slice(cursor, match.index))) return true;
    cursor = match.index + match[0].length;
  }
  return /[A-Za-z]/.test(prefix.slice(cursor));
}

function punctuationFrame(values: readonly string[]): string | null {
  // One observation is not evidence that a delimiter is shared. A wildcard means at
  // least two values by construction, so this only guards the degenerate call.
  if (values.length < 2) return null;

  const shortest = values.reduce(
    (min, value) => Math.min(min, value.length),
    Number.MAX_SAFE_INTEGER,
  );
  // A value must keep at least one character of its own: a token made only of
  // delimiters is not a value that was widened.
  const limit = Math.min(shortest - 1, MAX_DELIMITER_RUN);
  let length = 0;
  while (length < limit) {
    const char = values[0]![values[0]!.length - 1 - length]!;
    if (!DELIMITERS.has(char)) break;
    if (!values.every((value) => value[value.length - 1 - length] === char)) break;
    // A period after a word is a sentence's punctuation, not a frame: `secs.` widens to
    // `<*>` while `******<NUM>.` keeps its dot.
    if (char === '.') {
      const cut = values[0]!.length - length - 1;
      if (hasLiteralLetter(values[0]!.slice(0, cut))) break;
    }
    length++;
  }

  // Trim from the left while the run still touches a placeholder. `…~<IP>,` shares
  // `>,` with its siblings, but only the comma is a delimiter of the event; the `>`
  // closes the marker that the masking chain put there.
  while (length > 0) {
    const overlaps = values.some((value) => {
      const start = value.length - length;
      for (const match of value.matchAll(PLACEHOLDER_SPAN)) {
        if (start < match.index + match[0].length) return true;
      }
      return false;
    });
    if (!overlaps) break;
    length--;
  }
  if (length === 0) return null;

  return `<*>${values[0]!.slice(values[0]!.length - length)}`;
}

/** Which recovery rules are in play. Every default is the measured value. */
export interface FrameOptions {
  /**
   * Keep a bracket pair around a value no marker isolated.
   *
   * Only the ablation sets this to `false`: the rule is what recovers `[<*>]` on
   * Thunderbird and Mac, and the switch exists so the gain is a measurement.
   */
  readonly bracketFrame?: boolean;
}

/**
 * The token to put where a wildcard stood, given every value observed there.
 *
 * @param values - Masked tokens observed at one position. Duplicates are allowed
 *   and ignored; an empty list yields a bare wildcard.
 * @param lexicon - Placeholder vocabulary of the masking chain, so a literal
 *   `<init>` is not mistaken for a marker.
 */
export function enrichWildcard(
  values: readonly string[],
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
  options: FrameOptions = {},
): string {
  const distinct = [...new Set(values)].filter((value) => value.length > 0);
  if (distinct.length === 0) return '<*>';
  return (
    keyFrame(distinct, lexicon) ??
    quotedFrame(distinct) ??
    skeleton(distinct, lexicon) ??
    (options.bracketFrame === false ? null : bracketFrame(distinct)) ??
    punctuationFrame(distinct) ??
    '<*>'
  );
}

/**
 * Replace every wildcard of a template with its observed frame.
 *
 * @param tokens - The cluster's template tokens.
 * @param members - Masked token arrays of **all** members, aligned with `tokens`.
 * @param lexicon - Placeholder vocabulary of the masking chain.
 * @returns The enriched tokens; positions without a shared frame stay `<*>`.
 */
export function enrichTemplateTokens(
  tokens: readonly string[],
  members: readonly (readonly string[])[],
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
  options: FrameOptions = {},
): string[] {
  return tokens.map((token, position) => {
    if (token !== '<*>') return token;
    const values = members.map((member) => member[position] ?? '');
    return enrichWildcard(values, lexicon, options);
  });
}
