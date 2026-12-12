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
 * @returns Cluster ids the template may be written into, in input order.
 */
export function selectAdoptionTargets(
  template: string,
  evidence: readonly ClusterEvidence[],
  lexicon?: PlaceholderLexicon,
): number[] {
  const trimmed = template.trim();
  if (trimmed.length === 0) return [];

  const matches = PostProcessor.compile(trimmed, lexicon);
  const targets: number[] = [];

  for (const cluster of evidence) {
    if (cluster.members.length === 0) continue;
    if (cluster.members.every((member) => matches(member))) targets.push(cluster.clusterId);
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
 * Would this template capture a different cluster's event?
 *
 * This is the guard review was missing. A review answer may generalise a template —
 * that is the whole point, and it is what raises parsing accuracy when a literal is
 * really a value. But a generalisation can also swallow a *sibling* event:
 *
 * ```text
 * cluster A  Received block blk_<*> of size <*> from <IP>
 * cluster B  Received <*> of size <*> from <IP>        ← proposed for A
 * ```
 *
 * Cluster B's template now describes A's lines too, so one model answer merges two
 * events and both lose their identity. Measured on HDFS: 60.0% FTA without review,
 * 26.7% with it — a single corpus losing a third of its score to this mechanism.
 *
 * The check is deliberately structural rather than statistical: it asks whether the
 * proposed shape is compatible, position by position, with a shape another cluster
 * actually owns. "Compatible" includes "identical", because the write is per
 * cluster: review installs the answer into one cluster without aliasing it, so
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

    // Compatible means: at every position the two agree, or the proposal is a
    // placeholder and therefore matches whatever the sibling holds there.
    let compatible = true;
    for (let index = 0; index < proposed.length; index++) {
      const mine = proposed[index]!;
      if (mine === shape.tokens[index]) continue;
      if (!isPlaceholder(mine, lexicon)) {
        compatible = false;
        break;
      }
    }

    if (compatible) return true;
  }

  return false;
}
