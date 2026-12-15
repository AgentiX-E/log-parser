/**
 * Automatic combination selector — the machine-checkable half of "the best
 * measured configuration is the one the product ships".
 *
 * A published leaderboard ranks systems, but a rank by accuracy alone would pick
 * the oracle ceiling (it uses ground truth) or a paid hybrid whose FTA edge is
 * inside the noise floor. This module scores only *deliverable* combinations —
 * real deterministic or provider-backed systems with no failed dataset — by a
 * normalised utility that prices accuracy against tokens. A seam test then
 * asserts the product default is that winner, so the choice cannot drift.
 *
 * The formula is deliberately simple and inspectable:
 *
 *   efficiency = 1 / (1 + tokensPerThousandLines / costScale)
 *   utility    = accuracyWeight * FTA + costWeight * efficiency
 *
 * FTA is the anchor because GA saturates on Loghub-2.0 and PA alone rewards
 * over-splitting. Efficiency is 1 for a zero-token deterministic system and
 * decays toward 0 as spend grows, so a free engine beats a paid hybrid unless the
 * hybrid's FTA gain clears the explicit price. Weights are public, not tuned to
 * a favourite answer; the test feeds the published hybrid readback and requires
 * the free engine to win by that price.
 */
import type { SystemResult } from '@agentix-e/log-parser-core';

export interface SelectionWeights {
  /** Weight on template-level accuracy (FTA, already in [0,1]). */
  readonly accuracyWeight: number;
  /** Weight on token efficiency (also in [0,1]). */
  readonly costWeight: number;
  /** Tokens per 1k lines that halves efficiency; sets the price of accuracy. */
  readonly costScale: number;
}

export const DEFAULT_SELECTION: SelectionWeights = {
  accuracyWeight: 0.7,
  costWeight: 0.3,
  costScale: 10_000,
};

export interface RankedSystem {
  readonly id: string;
  readonly utility: number;
  readonly fta: number;
  readonly tokensPerThousandLines: number;
}

/** Token efficiency in [0,1]: 1 when free, halved at `costScale`. */
export function costEfficiency(tokensPerThousandLines: number, costScale: number): number {
  if (!(costScale > 0)) throw new Error('costScale must be positive');
  return 1 / (1 + Math.max(0, tokensPerThousandLines) / costScale);
}

/**
 * A system is deliverable if it is a real, fully-completed run that a user could
 * actually get. The oracle ceiling reads ground truth and a failed row publishes
 * a score for a run that did not finish; neither may win a product decision.
 */
export function isDeliverable(system: SystemResult): boolean {
  if (system.model === 'oracle' || system.system.includes('+oracle')) return false;
  if (system.failures.length > 0) return false;
  return system.family === 'deterministic' || system.family === 'hybrid' || system.family === 'llm';
}

function utilityOf(system: SystemResult, weights: SelectionWeights): number {
  const accuracy = system.macro.fta;
  const efficiency = costEfficiency(system.cost.tokensPerThousandLines, weights.costScale);
  return weights.accuracyWeight * accuracy + weights.costWeight * efficiency;
}

/**
 * Rank deliverable systems by normalised utility, best first. Ties are broken by
 * lower cost then lexicographic id so the result is deterministic across runs.
 */
export function rankSystems(
  systems: readonly SystemResult[],
  weights: SelectionWeights = DEFAULT_SELECTION,
): RankedSystem[] {
  const ranked = systems
    .filter(isDeliverable)
    .map((system) => ({
      id: system.system,
      utility: utilityOf(system, weights),
      fta: system.macro.fta,
      tokensPerThousandLines: system.cost.tokensPerThousandLines,
    }))
    .sort((a, b) => {
      if (b.utility !== a.utility) return b.utility - a.utility;
      if (a.tokensPerThousandLines !== b.tokensPerThousandLines) {
        return a.tokensPerThousandLines - b.tokensPerThousandLines;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  if (ranked.length === 0) throw new Error('no deliverable system to select from');
  return ranked;
}

/** The single best deliverable combination. */
export function selectBest(
  systems: readonly SystemResult[],
  weights: SelectionWeights = DEFAULT_SELECTION,
): RankedSystem {
  return rankSystems(systems, weights)[0]!;
}

export interface SelectionGuard {
  readonly ok: boolean;
  readonly shippedId: string;
  readonly winner: RankedSystem;
  readonly ranking: readonly RankedSystem[];
}

/**
 * Guard the seam: the id the product ships must be the scored winner. Throws on a
 * mismatch so CI fails rather than silently publishing a claim about a system the
 * selector would not choose.
 */
export function assertShippedIsBest(
  shippedId: string,
  systems: readonly SystemResult[],
  weights: SelectionWeights = DEFAULT_SELECTION,
): SelectionGuard {
  const ranking = rankSystems(systems, weights);
  const winner = ranking[0]!;
  const ok = winner.id === shippedId;
  if (!ok) {
    throw new Error(
      `shipped id '${shippedId}' does not match scored winner '${winner.id}' (utility ${winner.utility.toFixed(4)})`,
    );
  }
  return { ok, shippedId, winner, ranking };
}
