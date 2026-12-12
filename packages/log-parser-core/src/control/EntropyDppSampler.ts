/**
 * Information-aware diverse sampling.
 *
 * DPP alone answers "which samples are most different from each other". That is
 * necessary but not sufficient: the most different sample in a partition is
 * often the least informative one (a truncated line, a one-off warning). UNLEASH
 * measured that over 35% of samples chosen by log-parser-adjacent methods have
 * lower entropy than the average line of the same template — in other words, the
 * LLM is being shown the *boring* half of the partition.
 *
 * This sampler combines two signals:
 *
 * - **diversity** — the DPP marginal gain (what not to repeat), and
 * - **informativeness** — how many rare tokens the sample carries relative to
 *   its partition, i.e. how much of a new template it could reveal.
 *
 * Final score = diversityGain × (1 + informationScore), computed greedily. The
 * cost is unchanged (no extra LLM tokens); only the *choice* of samples changes,
 * which is why this is one of the few improvements that is free.
 */

import { DppSampler } from './DppSampler.js';
import { TfIdfVectorizer } from '../embedding/TfIdfVectorizer.js';

/** How to select representatives. */
export type SamplingStrategy = 'entropy-dpp' | 'dpp' | 'similar' | 'random';

/** A selected sample with the score that justified it. */
export interface SampledIndex {
  readonly index: number;
  readonly score: number;
  readonly information: number;
}

/**
 * Information score per log: share of tokens that are rare within the partition.
 *
 * A token is rare when it appears in at most `rareFraction` of the other lines.
 * Values are normalized to [0, 1] so they compose with DPP gains.
 */
export function informationScores(logs: readonly string[]): number[] {
  const tokenized = logs.map((log) => log.trim().split(/\s+/).filter(Boolean));
  const documentFrequency = new Map<string, number>();
  for (const tokens of tokenized) {
    for (const token of new Set(tokens)) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  }

  const total = Math.max(1, logs.length);
  return tokenized.map((tokens) => {
    if (tokens.length === 0) return 0;
    let rare = 0;
    for (const token of tokens) {
      // Every token was inserted into the map above, so the lookup always hits.
      const df = documentFrequency.get(token)!;
      if (df <= Math.max(1, Math.floor(total * 0.15))) rare += 1;
    }
    return rare / tokens.length;
  });
}

/** Diverse, information-weighted sampler. */
export class EntropyDppSampler {
  private readonly dpp = new DppSampler();
  private readonly tfidf = new TfIdfVectorizer();

  /**
   * Select up to `k` representative indices from a partition.
   *
   * @param logs - Partition members, in arrival order.
   * @param k - Maximum number of samples.
   * @param vectors - Optional embedding vectors. When omitted, TF-IDF is fitted
   *   on the partition itself, so the sampler still works without an embedding
   *   provider (the previous implementation silently fell back to `slice(0, k)`).
   * @param strategy - Selection strategy. `entropy-dpp` is the default.
   */
  select(
    logs: readonly string[],
    k: number,
    vectors?: readonly (readonly number[])[],
    strategy: SamplingStrategy = 'entropy-dpp',
  ): SampledIndex[] {
    if (logs.length === 0 || k <= 0) return [];
    if (logs.length <= k) {
      const info = informationScores(logs);
      return logs.map((_, index) => ({
        index,
        score: 1,
        information: info[index]!,
      }));
    }

    const information = informationScores(logs);

    if (strategy === 'random') {
      // Deterministic pseudo-random by index hash: reproducible runs matter more
      // than true randomness for benchmarking.
      const ranked = logs
        .map((log, index) => ({ index, key: hashString(log) }))
        .sort((a, b) => a.key - b.key)
        .slice(0, k);
      return ranked.map((entry) => ({
        index: entry.index,
        score: 1 / (1 + entry.key),
        information: information[entry.index]!,
      }));
    }

    if (strategy === 'similar') {
      const normalized = this.matrixFor(logs, vectors);
      const centroid = this.centroid(normalized);
      const scored = normalized.map((vector, index) => ({
        index,
        score: cosineTo(centroid, vector),
        information: information[index]!,
      }));
      return scored.sort((a, b) => b.score - a.score).slice(0, k);
    }

    const matrix = this.matrixFor(logs, vectors);
    if (strategy === 'dpp') {
      const picks = this.dpp.sample(matrix as number[][], k);
      return picks.map((index) => ({
        index,
        score: 1,
        information: information[index]!,
      }));
    }

    return this.entropyDpp(matrix, information, k);
  }

  /**
   * Greedy max-determinant selection weighted by information.
   *
   * Equivalent to DPP with a diagonal prior of `1 + information`, which is the
   * standard way to bias a determinantal point process towards items with higher
   * marginal utility without changing its diversity semantics.
   */
  private entropyDpp(
    vectors: readonly (readonly number[])[],
    information: readonly number[],
    k: number,
  ): SampledIndex[] {
    const n = vectors.length;
    const selected: number[] = [];
    const remaining = new Set<number>(Array.from({ length: n }, (_, i) => i));
    const results: SampledIndex[] = [];

    for (let step = 0; step < k && remaining.size > 0; step++) {
      // Seed the search with a real candidate instead of a sentinel: `remaining`
      // is non-empty here, so there is always something to compare against and
      // no `-1` outcome has to be handled.
      const candidates = [...remaining];
      let bestIndex = candidates[0]!;
      let bestDiversity = this.marginalDiversity(bestIndex, selected, vectors, information);

      for (const candidate of candidates.slice(1)) {
        const diversity = this.marginalDiversity(candidate, selected, vectors, information);
        if (diversity > bestDiversity) {
          bestIndex = candidate;
          bestDiversity = diversity;
        }
      }

      selected.push(bestIndex);
      remaining.delete(bestIndex);
      results.push({
        index: bestIndex,
        score: bestDiversity,
        information: information[bestIndex]!,
      });
    }

    return results;
  }

  /**
   * Marginal diversity of one candidate against the current selection.
   *
   * `prior` is the diagonal of the DPP kernel: items that carry more information
   * (rarer tokens) start with a larger marginal gain, and every selected item
   * subtracts its squared similarity — the standard greedy MAP step.
   */
  private marginalDiversity(
    candidate: number,
    selected: readonly number[],
    vectors: readonly (readonly number[])[],
    information: readonly number[],
  ): number {
    const prior = 1 + information[candidate]!;
    let diversity = prior;
    for (const chosen of selected) {
      const similarity = cosineTo(vectors[candidate]!, vectors[chosen]!);
      diversity -= similarity * similarity * prior;
    }
    return Math.max(0, diversity);
  }

  /**
   * Use the caller's vectors only when they describe every log.
   *
   * A provider that returns fewer vectors than inputs used to make `select`
   * return nothing at all, which silently starved the batch of samples. Falling
   * back to TF-IDF keeps the control plane working; the alternative is a wasted
   * partition.
   */
  private matrixFor(
    logs: readonly string[],
    vectors: readonly (readonly number[])[] | undefined,
  ): readonly (readonly number[])[] {
    if (vectors && vectors.length === logs.length) return vectors;
    return this.embed(logs);
  }

  private embed(logs: readonly string[]): number[][] {
    return this.tfidf.fitTransform(logs.map((log) => log.trim().split(/\s+/).filter(Boolean)));
  }

  private centroid(vectors: readonly (readonly number[])[]): number[] {
    if (vectors.length === 0) return [];
    const dims = vectors[0]!.length;
    const out = new Array<number>(dims).fill(0);
    for (const vector of vectors) {
      for (let i = 0; i < dims; i++) out[i]! += vector[i] ?? 0;
    }
    for (let i = 0; i < dims; i++) out[i]! /= vectors.length;
    return out;
  }
}

function cosineTo(a: readonly number[], b: readonly number[]): number {
  const dims = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < dims; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function hashString(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
