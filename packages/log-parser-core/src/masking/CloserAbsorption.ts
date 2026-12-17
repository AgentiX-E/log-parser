/**
 * A closer with no opener inside its token belongs to the value it follows.
 *
 * Loghub-2.0's annotators write `maxContainerCapability: <memory:8192, vCores:32>`
 * as `… vCores:<*>`: the `>` that closes `<memory:` (an opener that lives *before*
 * the token) is swallowed by the value rather than kept as literal text. Keeping it
 * produced `vCores:<NUM>>`, which no oracle template contains.
 *
 * Why this is principled rather than a patch: a `>` inside a token that has no
 * matching `<` in that same token cannot be balanced by anything the token owns, so
 * it is not part of the token's own frame — it is trailing punctuation that the
 * value run continues through. The inverse reading (keep it as a literal) is the one
 * that produced a template no member line can render back.
 *
 * Measured over all 32,000 Loghub-2.0 annotations (`benchmark/annotation-claims.ts`):
 * **190 token positions won, 11 lost** — Hadoop 148/0, Mac 42/11. The 11 are the
 * Mac `-[Class method]` families, where the annotation keeps the bracket interior
 * as literal text; they are the reason the rule is limited to an *unmatched* closer
 * and does not touch a balanced one.
 *
 * This runs as a drain-ts `TokenNormalizer`, i.e. after masking and before
 * clustering, because the decision needs the placeholders that masking produces:
 * `32>` alone says nothing, `vCores:<NUM>>` says everything.
 */

/** Name reported to the miner and to any snapshot that records normalizers. */
export const CLOSER_ABSORPTION_NAME = 'closer-absorption';

/** A masked value: `<NUM>`, `<IP>`, or the generic wildcard `<*>`. */
const PLACEHOLDER = /<[A-Za-z_*]+>/g;

/** Inclusive-exclusive character spans of the placeholders in a token. */
function placeholderSpans(token: string): [number, number][] {
  const spans: [number, number][] = [];
  PLACEHOLDER.lastIndex = 0;
  for (let match = PLACEHOLDER.exec(token); match !== null; match = PLACEHOLDER.exec(token)) {
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

/**
 * Remove the one `>` in the token that has no `<` to close inside it.
 *
 * Tokens without a placeholder are returned untouched: without a masked value there
 * is no value for the closer to belong to, and the character is ordinary text
 * (`1>0`, a shell redirect, a comparison). Tokens whose every `>` is balanced by a
 * `<` in the same token are untouched too — that is a frame the token owns.
 */
export function absorbTrailingCloser(token: string): string {
  // Fast path: the overwhelming majority of tokens have no `>` at all.
  if (!token.includes('>') || !token.includes('<')) return token;
  const spans = placeholderSpans(token);
  if (spans.length === 0) return token;
  const inPlaceholder = (index: number): boolean =>
    spans.some(([start, end]) => index >= start && index < end);
  const afterPlaceholder = (index: number): boolean => spans.some(([, end]) => end === index);

  let depth = 0;
  let target = -1;
  let hasLiteralOpener = false;
  for (let index = 0; index < token.length; index += 1) {
    if (inPlaceholder(index)) continue;
    const character = token[index];
    if (character === '>') {
      if (depth === 0 && (afterPlaceholder(index) || hasLiteralOpener)) target = index;
      else depth -= 1;
    } else if (character === '<') {
      depth += 1;
      hasLiteralOpener = true;
    }
  }
  if (target < 0) return token;
  return token.slice(0, target) + token.slice(target + 1);
}

/** What a drain-ts `TokenNormalizer` returns. */
export interface NormalizedTokens {
  readonly tokens: readonly string[];
  readonly changes: readonly string[];
}

/**
 * Token normalizer that absorbs an unmatched closer into the preceding value.
 *
 * Registered on `TemplateMinerConfig.tokenNormalizers`, so drain-ts applies it to
 * every line before it reaches the tree, and applied by `DrainDataPlane.maskedTokens`
 * as well so the pipeline's own view of a line cannot disagree with the tree's.
 */
export class CloserAbsorptionNormalizer {
  readonly name = CLOSER_ABSORPTION_NAME;

  normalize(tokens: readonly string[], _paramStr: string, collectChanges = true): NormalizedTokens {
    let changed: string[] | null = null;
    const out: string[] = [];
    for (const token of tokens) {
      const absorbed = absorbTrailingCloser(token);
      if (absorbed === token) {
        out.push(token);
        continue;
      }
      if (changed === null) changed = [];
      if (collectChanges) changed.push(`${token} -> ${absorbed}`);
      out.push(absorbed);
    }
    if (changed === null) return { tokens, changes: [] };
    return { tokens: out, changes: changed };
  }
}
