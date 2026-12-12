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
const KEY_FRAME = /^([^=\s<]{1,40}=)(?=.)/;

/** A balanced placeholder at the start of a string: `<IP>`, `<*>`. */
const LEADING_PLACEHOLDER = /^<[A-Za-z_*]+>/;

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

/**
 * The key frame every observation shares.
 *
 * @returns `name=<*>` when the frame is literal, identical across observations and
 *   followed by a well-formed value; `null` otherwise.
 */
function keyFrame(values: readonly string[]): string | null {
  const head = KEY_FRAME.exec(values[0]!);
  if (head === null) return null;

  const frame = head[1]!;

  for (const value of values) {
    const match = KEY_FRAME.exec(value);
    if (match === null || match[1] !== frame) return null;

    const remainder = value.slice(frame.length);
    // `<<NUM>…` is a value whose masking did not close on a boundary. Keeping the
    // key here would produce `msgid=<*>`, a template no oracle contains.
    if (remainder.startsWith('<') && !LEADING_PLACEHOLDER.test(remainder)) return null;
  }

  return `${frame}<*>`;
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

  for (const value of values) {
    const parts = segments(value, lexicon);
    if (parts.length !== first.length) return null;
    if (markerCount(parts) !== markerCount(first)) return null;
    for (let index = 0; index < parts.length; index++) {
      if (parts[index] !== first[index]) return null;
    }
  }

  // One variable with a frame, not a frame around several: `<*>,` and `(<*>)` are a
  // delimiter wrapped around one value, while `<*>:<*>` is the *shape* of a value —
  // which is exactly what a wildcard exists to absorb. Keeping the latter made
  // Proxifier's `lifetime <*>:<*>` describe something the oracle calls `<*>` and cost
  // 1.5pp FTA there, while the single-marker frames gained 28.3pp PA on Thunderbird.
  return markerCount(first) === 1 ? first.join('') : null;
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
): string {
  const distinct = [...new Set(values)].filter((value) => value.length > 0);
  if (distinct.length === 0) return '<*>';
  return keyFrame(distinct) ?? skeleton(distinct, lexicon) ?? '<*>';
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
): string[] {
  return tokens.map((token, position) => {
    if (token !== '<*>') return token;
    const values = members.map((member) => member[position] ?? '');
    return enrichWildcard(values, lexicon);
  });
}
