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
 * @returns Cluster ids the template may be written into, in input order.
 */
export function selectAdoptionTargets(
  template: string,
  evidence: readonly ClusterEvidence[],
): number[] {
  const trimmed = template.trim();
  if (trimmed.length === 0) return [];

  const matches = PostProcessor.compile(trimmed);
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

/** A token that stands for a variable. */
function isPlaceholder(token: string): boolean {
  return token.length > 2 && token.startsWith('<') && token.endsWith('>');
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
 * actually owns, and whether the two differ at all. Identical shapes are not a
 * collision — adopting a template that already exists changes nothing.
 *
 * @param template - Proposed template.
 * @param tokenize - Data-plane tokenizer, so shapes are compared the way Drain sees them.
 * @param shapes - Templates of every other cluster, tokenized.
 * @param selfId - Cluster the answer is for; its own shape cannot collide with itself.
 */
export function collidesWithEvent(
  template: string,
  tokenize: (text: string) => string[],
  shapes: readonly EventShape[],
  selfId: number,
): boolean {
  const proposed = tokenize(template);
  if (proposed.length === 0) return false;

  for (const shape of shapes) {
    if (shape.clusterId === selfId) continue;
    if (shape.tokens.length !== proposed.length) continue;

    let compatible = true;
    let different = false;

    for (let index = 0; index < proposed.length; index++) {
      const mine = proposed[index]!;
      const theirs = shape.tokens[index]!;
      if (mine === theirs) continue;
      different = true;
      if (!isPlaceholder(mine)) {
        compatible = false;
        break;
      }
    }

    if (compatible && different) return true;
  }

  return false;
}
