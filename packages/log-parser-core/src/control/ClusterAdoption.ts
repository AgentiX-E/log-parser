/**
 * Per-cluster adoption of a model answer.
 *
 * The control plane hands the model a *partition* — a group of misses that a
 * clustering heuristic thought looked similar. A partition is not a claim that
 * its members are the same event, and installing one extracted template on every
 * cluster of the partition asserts something the evidence never supported:
 *
 * - a DBSCAN merge of `disk read <*> bytes` and `disk wrote <*> bytes` produced
 *   one partition, one call, and one answer — applied to both clusters, which
 *   collapsed two events into one and lost *both*;
 * - the measured consequence was a −14.4pp swing on HDFS and −6.5pp on Proxifier
 *   in the first hybrid readback, i.e. the mechanism that was supposed to help
 *   was the single largest source of loss.
 *
 * The only question the evidence can actually answer is *does the answer account
 * for the lines this cluster contains?* This module answers it per cluster, so a
 * wrong merge costs nothing instead of costing accuracy.
 */
import { PostProcessor } from './PostProcessor.js';
import { escapeRegExp } from '../templating/TemplateRegex.js';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  type PlaceholderLexicon,
} from '../templating/PlaceholderLexicon.js';

/** A cluster's observed members, used as the evidence for adoption. */
export interface ClusterEvidence {
  /** Drain cluster id the members belong to. */
  readonly clusterId: number;
  /** Representative lines recorded for that cluster (bounded by the pipeline). */
  readonly members: readonly string[];
  /**
   * Template already in force for this cluster, when known.
   *
   * Supplying it turns adoption from *may this template describe these lines* into
   * *may this template replace the one in force* — see {@link isWidening} for why the
   * second question is the one that protects accuracy.
   */
  readonly currentTemplate?: string;
  /**
   * True when {@link members} is every line the cluster holds, not a bounded sample.
   *
   * Only a complete evidence set can license a narrowing: the claim "every line of
   * this cluster carries this literal" is then a fact rather than an induction from
   * a sample.
   */
  readonly complete?: boolean;
}

/**
 * Compile one template token into a matcher over concrete tokens.
 *
 * A placeholder matches a non-empty run of non-whitespace characters, which is the
 * same reading the data plane gives it, so `name=<*>` matches `name=root` and
 * `ask <*>:<*>` matches `ask <*>:50010`.
 */
function tokenPattern(token: string, lexicon: PlaceholderLexicon): RegExp {
  const parts: string[] = [];
  let index = 0;
  while (index < token.length) {
    const open = token.indexOf('<', index);
    const close = open < 0 ? -1 : token.indexOf('>', open);
    if (open < 0 || close < 0) {
      parts.push(escapeRegExp(token.slice(index)));
      break;
    }
    const candidate = token.slice(open, close + 1);
    if (!lexicon.isPlaceholderToken(candidate)) {
      parts.push(escapeRegExp(token.slice(index, open + 1)));
      index = open + 1;
      continue;
    }
    parts.push(`${escapeRegExp(token.slice(index, open))}\\S+`);
    index = close + 1;
  }
  return new RegExp(`^${parts.join('')}$`);
}

/**
 * The same pattern, with every placeholder captured and match indices exposed.
 *
 * `erasedLiterals` needs to know which characters of a concrete witness were
 * matched by the proposal's wildcards rather than by its literal text: substring
 * containment could not tell the hyphens of `network-vif-plugged:` from the
 * separators between five wildcard groups.
 */
function tokenPatternWithGroups(
  token: string,
  lexicon: PlaceholderLexicon,
): { regex: RegExp; groups: readonly number[] } {
  let source = '';
  const groups: number[] = [];
  let count = 0;
  let index = 0;
  while (index < token.length) {
    const open = token.indexOf('<', index);
    const close = open < 0 ? -1 : token.indexOf('>', open);
    if (open < 0 || close < 0) {
      source += escapeRegExp(token.slice(index));
      break;
    }
    const candidate = token.slice(open, close + 1);
    if (!lexicon.isPlaceholderToken(candidate)) {
      source += escapeRegExp(token.slice(index, open + 1));
      index = open + 1;
      continue;
    }
    source += `${escapeRegExp(token.slice(index, open))}(\\S+)`;
    count += 1;
    groups.push(count);
    index = close + 1;
  }
  return { regex: new RegExp(`^${source}$`, 'd'), groups };
}

/**
 * Is one token at least as general as another?
 *
 * Generality is a partial order: a token is at least as general as another when
 * every concrete token the second one matches, the first one matches too. That makes
 * `<*>` generalise `<*>:50010`, makes `<NUM>` and `<*>` interchangeable, and makes
 * any token with different literal text narrower than the one it replaces — including
 * when both carry placeholders, because the literal segment it keeps was chosen from
 * a sample rather than observed as a stable frame.
 */
export function isAtLeastAsGeneralToken(
  proposed: string,
  current: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  if (proposed === current) return true;
  return tokenPattern(proposed, lexicon).test(concreteWitness(current, lexicon));
}

/**
 * A concrete token that stands for every token the template token matches.
 *
 * Testing the proposed pattern against the *template* text let `\S+` consume the
 * placeholder's own angle brackets: `<*>>.` matched `<*>.` by reading `<*` as the
 * value and the closing `>` as the literal, so a narrower proposal passed as a
 * widening (`<ISBindingImageDescriptor: <*>>.` over `<*>.`, 20 Mac lines). One
 * private-use character per placeholder cannot be mistaken for literal syntax, so
 * the test asks whether the proposal still covers the skeleton of the token in
 * force instead of whether it happens to match the placeholder's spelling.
 */
function concreteWitness(token: string, lexicon: PlaceholderLexicon): string {
  if (!token.includes('<')) return token;
  let result = '';
  let index = 0;
  while (index < token.length) {
    const open = token.indexOf('<', index);
    if (open < 0) {
      result += token.slice(index);
      break;
    }
    const close = token.indexOf('>', open);
    if (close < 0) {
      result += token.slice(index);
      break;
    }
    const candidate = token.slice(open, close + 1);
    if (!lexicon.isPlaceholderToken(candidate)) {
      result += token.slice(index, open + 1);
      index = open + 1;
      continue;
    }
    result += token.slice(index, open) + '\uE000';
    index = close + 1;
  }
  return result;
}

/**
 * Does this proposal only widen what the cluster already matches?
 *
 * The coverage rule alone is not enough, and the measurement that showed it is in
 * the hybrid readback: the model answered with templates that were *narrower* than
 * the ones in force —
 *
 * ```text
 * in force  BLOCK* ask <*>:<*>      to delete <*> …
 * answer    BLOCK* ask <*>:50010    to delete blk_<NUM> …
 * ```
 *
 * — and every one of them passed, because a more specific template still matches
 * the members it was derived from. That is the wrong direction: the evidence is a
 * bounded sample of the cluster, so a sample can prove that a literal *appears*, and
 * never that it *always* appears. Widening is verifiable from a sample (a member the
 * template does not match is grounds for refusal); narrowing is not.
 *
 * So a write may only move up the generality order. The cost of the rule is one
 * kind of answer — "this wildcard is really a literal" — and that answer is worth
 * exactly as much as the sample it was derived from, which is nothing.
 *
 * @param isValueLiteral - Optional licence for erasing a literal segment into a
 *   placeholder. When omitted every widening is accepted (the pre-gate rule); the
 *   pipeline supplies a predicate built from its masking chain, so a model answer
 *   cannot trade an event word for a wildcard without evidence.
 */
/** Recorded member lines of the cluster whose template is being rewritten. */
export interface LiteralEvidenceContext {
  readonly members: readonly string[];
}

/**
 * A literal licence, optionally aware of the lines the proposal was written for.
 *
 * A token masked alone can read as a value while the data plane leaves that same
 * token literal in its line: `com.huawei.health` masks to a hostname out of
 * context, and `eth1:` does too. The context lets a gate answer for the line it
 * actually came from instead of a one-token world.
 */
export type ValueLiteralGate = (literal: string, context?: LiteralEvidenceContext) => boolean;

/** True when the proposal never trades a literal segment of `current` for a placeholder. */
function erasesLiteralText(
  proposed: string,
  current: string,
  lexicon: PlaceholderLexicon,
): boolean {
  const next = proposed.trim().split(/\s+/).filter(Boolean);
  const before = current.trim().split(/\s+/).filter(Boolean);
  if (next.length !== before.length) return true;
  for (let index = 0; index < next.length; index += 1) {
    if (erasedLiterals(before[index]!, next[index]!, lexicon).length > 0) return true;
  }
  return false;
}

export function isWidening(
  proposed: string,
  current: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
  isValueLiteral?: ValueLiteralGate,
  context?: LiteralEvidenceContext,
): boolean {
  const next = proposed.trim().split(/\s+/).filter(Boolean);
  const before = current.trim().split(/\s+/).filter(Boolean);
  if (next.length !== before.length) return false;
  for (let index = 0; index < next.length; index++) {
    const token = next[index]!;
    const previous = before[index]!;
    if (!isAtLeastAsGeneralToken(token, previous, lexicon)) return false;
    if (token === previous || isValueLiteral === undefined) continue;
    for (const literal of erasedLiterals(previous, token, lexicon)) {
      if (!isValueLiteral(literal, context)) return false;
    }
  }
  return true;
}

/**
 * Literal text a widening proposal erases from one token.
 *
 * A token is a mix of literal segments and placeholders. The proposal's wildcard
 * captures are read against the concrete witness of the token in force: any
 * literal character of that witness matched by a proposal wildcard is being
 * traded for a placeholder, and the replacement is only as good as the evidence
 * that the segment is a value. Matching captures instead of testing substring
 * containment stops `network-vif-plugged:<*>` from passing as a widening of
 * `network-vif-plugged:<*>-<*>-<*>-<*>-<*>` merely because hyphens also occur in
 * its prefix.
 */
function erasedLiterals(token: string, proposed: string, lexicon: PlaceholderLexicon): string[] {
  const witness = concreteWitness(token, lexicon);
  const { regex, groups } = tokenPatternWithGroups(proposed, lexicon);
  const match = regex.exec(witness) as
    (RegExpExecArray & { indices?: (readonly [number, number] | undefined)[] }) | null;
  if (match === null || match.indices === undefined) return [];

  // Which witness positions are literal characters of the token in force.
  const isLiteral = new Array<boolean>(witness.length).fill(true);
  let position = 0;
  let index = 0;
  while (index < token.length) {
    const open = token.indexOf('<', index);
    const close = open < 0 ? -1 : token.indexOf('>', open);
    if (open < 0 || close < 0) break;
    const candidate = token.slice(open, close + 1);
    if (!lexicon.isPlaceholderToken(candidate)) {
      position += open + 1 - index;
      index = open + 1;
      continue;
    }
    position += open - index;
    isLiteral[position] = false;
    position += 1;
    index = close + 1;
  }

  const erased = new Array<boolean>(witness.length).fill(false);
  for (const group of groups) {
    const span = match.indices[group];
    if (span === undefined) continue;
    for (let positionIndex = span[0]; positionIndex < span[1]; positionIndex += 1) {
      erased[positionIndex] = true;
    }
  }

  // Return the whole literal chunk a wildcard touches, not only the characters it
  // captured: `u0` widened to `u<*>` captures `0`, but the thing being licensed is
  // the numbered name `u0`, and a licence must see the token it is asked about.
  const literals: string[] = [];
  let chunkStart = -1;
  for (let positionIndex = 0; positionIndex <= witness.length; positionIndex += 1) {
    const literal = positionIndex < witness.length && isLiteral[positionIndex] === true;
    if (literal && chunkStart < 0) {
      chunkStart = positionIndex;
      continue;
    }
    if (literal || chunkStart < 0) continue;
    let touched = false;
    for (let cursor = chunkStart; cursor < positionIndex; cursor += 1) {
      if (erased[cursor] === true) {
        touched = true;
        break;
      }
    }
    if (touched) literals.push(witness.slice(chunkStart, positionIndex));
    chunkStart = -1;
  }
  return literals;
}

/**
 * Would this proposal open a token the data plane refused to treat as a value?
 *
 * Narrower than {@link isWidening} in exactly one place, and the place is measured.
 * HPC carries two events that differ in the fourth fan position: one writes `****`,
 * the other a number. Each was asked its own question and each was answered
 * correctly; then the numeric answer — `(<*> <*> <*> <*> <*> <*>)` — matched the
 * `****` cluster too, and widening it there turned 79 correctly parsed lines into
 * the neighbour's event.
 *
 * What separates `****` from a value is the pipeline's own judgement, not a new
 * heuristic: the masking chain looks at `****` and declines, because a token with no
 * word character in it carries no value. An answer about a *different* cluster has
 * no standing to overrule that. A literal that could be a value (`ready`, `blk_7`)
 * is still widened by a sibling's answer, which is what refinement means.
 */
export function opensSymbolicToken(
  proposed: string,
  current: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  const next = proposed.trim().split(/\s+/).filter(Boolean);
  const before = current.trim().split(/\s+/).filter(Boolean);
  if (next.length !== before.length) return false;
  for (let index = 0; index < next.length; index++) {
    const token = before[index]!;
    if (
      !isPlaceholder(token, lexicon) &&
      !/[\p{L}\p{N}]/u.test(token) &&
      hasPlaceholder(next[index]!, lexicon)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Clusters a template may be adopted into.
 *
 * A cluster qualifies only when **every** member the pipeline recorded is
 * accounted for by the template. The rule is deliberately one-sided:
 *
 * - accepting a template that covers the members cannot narrow the cluster, so it
 *   cannot destroy an event that the deterministic data plane got right;
 * - refusing a template leaves the cluster exactly as Drain built it, which is the
 *   measured baseline — the failure mode of a refusal is "no gain", never "loss".
 *
 * A cluster with no recorded members is *not* adopted: there is no evidence to
 * verify against, and an unverifiable write is indistinguishable from a guess.
 *
 * @param template - The post-processed template returned by the model.
 * @param evidence - Recorded members per cluster.
 * @param lexicon - Placeholder vocabulary of the data plane that produced the
 *   members. A chain that emits its own names (`<BLOCK_ID>`) must be compiled
 *   with the matching lexicon, otherwise its placeholders read as literal text
 *   and every answer is refused.
 * @param askedClusters - Clusters that contributed a sample to this answer. When
 *   omitted, every cluster is treated as askable (the pre-provenance rule); when
 *   given, a cluster outside it may only be adopted as a duplicate — see
 *   {@link opensSymbolicToken}.
 * @param isValueLiteral - Optional licence for erasing a literal segment, forwarded
 *   to {@link isWidening}.
 * @returns Cluster ids the template may be written into, in input order.
 */
export function selectAdoptionTargets(
  template: string,
  evidence: readonly ClusterEvidence[],
  lexicon?: PlaceholderLexicon,
  askedClusters?: readonly number[],
  isValueLiteral?: ValueLiteralGate,
): number[] {
  const trimmed = template.trim();
  if (trimmed.length === 0) return [];

  const matches = PostProcessor.compile(trimmed, lexicon);
  const targets: number[] = [];
  const asked = askedClusters === undefined ? undefined : new Set(askedClusters);

  for (const cluster of evidence) {
    if (cluster.members.length === 0) continue;
    const covered = cluster.members.every((member) => matches(member));
    if (cluster.currentTemplate !== undefined) {
      // A cluster whose own samples produced this answer may be widened: the model
      // saw a line from it, so "this literal is a value" is evidence it can give.
      // A cluster that only *matched* the answer has given no such evidence: it may
      // receive a wider template only when every literal it erases is licensed by
      // the same value predicate (and never a symbolic token), and it may not be
      // narrowed at all. Without the value gate a model answer for one event erased
      // the words of a sibling it was never asked about — Thunderbird's
      // `<*> <*> <*> <*>` collapsed every four-token event in its partition.
      const sampled = asked === undefined || asked.has(cluster.clusterId);
      const widens = isWidening(trimmed, cluster.currentTemplate, lexicon, isValueLiteral, {
        members: cluster.members,
      });
      // Complete evidence can license the one direction a sample cannot: when every
      // line the cluster holds is in the evidence and all of them match the proposal,
      // "this literal is constant" is verified rather than induced. The literal gate
      // still governs the opposite direction — completeness never turns a word into
      // a value — so a proposal that erases any literal segment is refused.
      const narrows =
        cluster.complete === true &&
        covered &&
        !erasesLiteralText(
          trimmed,
          cluster.currentTemplate,
          lexicon ?? DEFAULT_PLACEHOLDER_LEXICON,
        );
      const allowed = sampled
        ? widens || narrows
        : widens && !opensSymbolicToken(trimmed, cluster.currentTemplate, lexicon);
      if (!allowed) continue;
    }
    if (covered) targets.push(cluster.clusterId);
  }

  return targets;
}

/** A cluster's template, already tokenized by the data plane. */
export interface EventShape {
  readonly clusterId: number;
  readonly tokens: readonly string[];
}

/** A token that stands for a variable. Unknown angle runs are literal text. */
export function isPlaceholder(
  token: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  return lexicon.isPlaceholderToken(token);
}

/**
 * Does this token contain a placeholder, whole or framed?
 *
 * `overlap:<*>` is not a whole-token placeholder, but its trailing wildcard is
 * still a placeholder: a merge that reconciles it against `overlap:false` must
 * read it as a widening rather than as two conflicting literals.
 */
export function hasPlaceholder(
  token: string,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  let index = 0;
  while (index < token.length) {
    const open = token.indexOf('<', index);
    if (open < 0) return false;
    const close = token.indexOf('>', open);
    if (close < 0) return false;
    if (lexicon.isPlaceholderToken(token.slice(open, close + 1))) return true;
    index = open + 1;
  }
  return false;
}

/**
 * Would this template capture a different cluster's event?
 *
 * This is the guard a permissive adoption path was missing. An answer may generalise
 * a template — that is the whole point, and it is what raises parsing accuracy when a
 * literal is really a value — but a generalisation can also swallow a *sibling*:
 *
 * ```text
 * cluster A  Received block blk_<*> of size <*> from <IP>
 * cluster B  Received <*> of size <*> from <IP>        ← proposed for A
 * ```
 *
 * Cluster B's template now describes A's lines too, so one model answer merges two
 * events and both lose their identity.
 *
 * The check is deliberately structural rather than statistical: it asks whether the
 * proposed shape is compatible, position by position, with a shape another cluster
 * actually owns. "Compatible" includes "identical", because the write is per
 * cluster: adoption installs the answer into one cluster without aliasing it, so
 * giving cluster A the exact template cluster B already has leaves two clusters
 * sharing one template, and aggregation then cannot tell the two events apart. The
 * earlier rule required the shapes to differ, on the reasoning that adopting a
 * template that already exists changes nothing — true of a global registry, false
 * of a per-cluster write.
 *
 * @param template - Proposed template.
 * @param tokenize - Data-plane tokenizer, so shapes are compared the way Drain sees them.
 * @param shapes - Templates of every other cluster, tokenized.
 * @param selfId - Cluster the answer is for; its own shape cannot collide with itself.
 * @param lexicon - Placeholder vocabulary; a literal `<init>` is not a wildcard.
 */
export function collidesWithEvent(
  template: string,
  tokenize: (text: string) => string[],
  shapes: readonly EventShape[],
  selfId: number,
  lexicon: PlaceholderLexicon = DEFAULT_PLACEHOLDER_LEXICON,
): boolean {
  const proposed = tokenize(template);
  if (proposed.length === 0) return false;

  for (const shape of shapes) {
    if (shape.clusterId === selfId) continue;
    if (shape.tokens.length !== proposed.length) continue;

    // Compatible means: at every position the two agree, or the proposal covers
    // whatever the sibling holds there. Coverage is the generality order, not a
    // whole-token placeholder test: a framed placeholder (`port:<*>`) matches a
    // sibling's `port:12345` and would swallow that event just as `<*>` does.
    let compatible = true;
    for (let index = 0; index < proposed.length; index++) {
      const mine = proposed[index]!;
      if (mine === shape.tokens[index]) continue;
      if (!isAtLeastAsGeneralToken(mine, shape.tokens[index]!, lexicon)) {
        compatible = false;
        break;
      }
    }

    if (compatible) return true;
  }

  return false;
}
