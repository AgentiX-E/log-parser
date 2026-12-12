import type { IEmbeddingProvider } from '../embedding/IEmbeddingProvider.js';
import { TfIdfVectorizer } from '../embedding/TfIdfVectorizer.js';
import { cosineDistance } from '../embedding/Similarity.js';
import type { PartitioningMethod } from '../pipeline/types.js';

/** A log event queued for batch processing through the control plane. */
export interface MissEvent {
  readonly logMessage: string;
  readonly tokens: readonly string[];
  readonly timestamp: number;
  /** Drain cluster this event created, when known. */
  readonly clusterId?: number;
}

/** Configuration for {@link PartitioningEngine}. */
export interface PartitioningConfig {
  /** Clustering method. `single` puts everything in one group (ablation baseline). */
  readonly method?: PartitioningMethod;
  /** DBSCAN neighbourhood radius on cosine distance. */
  readonly epsilon?: number;
  /** DBSCAN minimum neighbourhood size. */
  readonly minPoints?: number;
  /**
   * Partition per token-count bucket before running the O(n²) distance matrix.
   *
   * Logs with different token counts cannot share a template, so this is a
   * lossless restriction that removes most of the quadratic cost. It is the
   * cheapest available substitute for the LSH pre-filter proposed by LogLSHD.
   */
  readonly bucketByTokenCount?: boolean;
  /** Keep DBSCAN noise points as singleton groups instead of dropping them. */
  readonly keepNoiseAsSingletons?: boolean;
}

/**
 * Partitioning engine — groups miss events into clusters.
 *
 * Embedding chain:
 * - IEmbeddingProvider injected → semantic embedding → cosine distance → DBSCAN
 * - No provider → built-in TF-IDF → cosine distance → DBSCAN (always available)
 *
 * The previous implementation ignored every hyperparameter passed by the
 * pipeline (epsilon and minPoints were hard-coded at the call site), so
 * partitioning could not be ablated. All knobs are now honoured.
 */
export class PartitioningEngine {
  private readonly tfidf = new TfIdfVectorizer();
  private readonly epsilon: number;
  private readonly minPoints: number;
  private readonly method: PartitioningMethod;
  private readonly bucketByTokenCount: boolean;
  private readonly keepNoiseAsSingletons: boolean;

  constructor(
    private readonly embeddingProvider?: IEmbeddingProvider,
    config: PartitioningConfig = {},
  ) {
    this.epsilon = config.epsilon ?? 0.5;
    this.minPoints = config.minPoints ?? 3;
    this.method = config.method ?? 'dbscan';
    this.bucketByTokenCount = config.bucketByTokenCount ?? true;
    this.keepNoiseAsSingletons = config.keepNoiseAsSingletons ?? true;
  }

  /** Group miss events into partitions. */
  async partition(logs: readonly MissEvent[]): Promise<readonly MissEvent[][]> {
    if (logs.length === 0) return [];
    if (logs.length === 1) return [[logs[0]!]];
    if (this.method === 'single') return [[...logs]];

    if (this.method === 'hierarchical') {
      return this.partitionHierarchical(logs);
    }

    if (!this.bucketByTokenCount) {
      return this.clusterGroup(logs);
    }

    const buckets = new Map<number, MissEvent[]>();
    for (const event of logs) {
      const size = event.tokens.length;
      const bucket = buckets.get(size);
      if (bucket) bucket.push(event);
      else buckets.set(size, [event]);
    }

    const groups: MissEvent[][] = [];
    for (const bucket of buckets.values()) {
      const clustered = await this.clusterGroup(bucket);
      groups.push(...clustered);
    }
    return groups;
  }

  private async clusterGroup(logs: readonly MissEvent[]): Promise<MissEvent[][]> {
    if (logs.length === 1) return [[logs[0]!]];

    const vectors = await this.computeVectors(logs);
    const distanceMatrix = this.computeDistanceMatrix(vectors);
    const labels = this.dbscan(distanceMatrix, this.epsilon, this.minPoints);

    const groups = new Map<number, MissEvent[]>();
    const noise: MissEvent[] = [];
    for (let i = 0; i < logs.length; i++) {
      const label = labels[i]!;
      if (label === -1) {
        noise.push(logs[i]!);
        continue;
      }
      const group = groups.get(label);
      if (group) group.push(logs[i]!);
      else groups.set(label, [logs[i]!]);
    }

    const out = [...groups.values()];
    if (this.keepNoiseAsSingletons) {
      for (const event of noise) out.push([event]);
    }
    return out;
  }

  /**
   * Agglomerative single-link partitioning.
   *
   * Cheaper to reason about than DBSCAN when the expected cluster count is large
   * and partitions are small (the control plane sees at most `batch.maxSize`
   * events at a time). Provided so the `hierarchical` config value is real
   * rather than a documented-but-unimplemented option.
   */
  private partitionHierarchical(logs: readonly MissEvent[]): MissEvent[][] {
    const n = logs.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => {
      let root = x;
      while (parent[root] !== root) root = parent[root]!;
      while (parent[x] !== root) {
        const next = parent[x]!;
        parent[x] = root;
        x = next;
      }
      return root;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const tokenSets = logs.map((log) => new Set(log.tokens));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = tokenSets[i]!;
        const b = tokenSets[j]!;
        let intersection = 0;
        for (const token of a) if (b.has(token)) intersection += 1;
        const unionSize = a.size + b.size - intersection;
        const similarity = unionSize === 0 ? 1 : intersection / unionSize;
        if (similarity >= 1 - this.epsilon) union(i, j);
      }
    }

    const groups = new Map<number, MissEvent[]>();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      const group = groups.get(root);
      if (group) group.push(logs[i]!);
      else groups.set(root, [logs[i]!]);
    }
    return [...groups.values()];
  }

  private async computeVectors(logs: readonly MissEvent[]): Promise<number[][]> {
    if (this.embeddingProvider) {
      const result = await this.embeddingProvider.embed(logs.map((l) => l.logMessage));
      return result.vectors.map((v) => Array.from(v));
    }
    // Built-in TF-IDF fallback — zero deps, zero network, always available
    return this.tfidf.fitTransform(logs.map((l) => l.tokens));
  }

  private computeDistanceMatrix(vectors: number[][]): number[][] {
    const n = vectors.length;
    const matrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < i; j++) {
        const dist = cosineDistance(vectors[i]!, vectors[j]!);
        matrix[i]![j] = dist;
        matrix[j]![i] = dist;
      }
    }
    return matrix;
  }

  /** Self-implemented DBSCAN clustering algorithm. */
  private dbscan(distanceMatrix: number[][], epsilon: number, minPoints: number): number[] {
    const n = distanceMatrix.length;
    const labels = new Array<number>(n).fill(-2); // -2 = unvisited
    let clusterId = 0;

    const regionQuery = (pointIdx: number): number[] => {
      const neighbors: number[] = [];
      for (let i = 0; i < n; i++) {
        if (distanceMatrix[pointIdx]![i]! <= epsilon) {
          neighbors.push(i);
        }
      }
      return neighbors;
    };

    const expandCluster = (pointIdx: number, neighbors: number[]): void => {
      labels[pointIdx] = clusterId;
      const queue = [...neighbors];
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (labels[current] === -1) labels[current] = clusterId;
        if (labels[current] !== -2) continue;
        labels[current] = clusterId;
        const cn = regionQuery(current);
        if (cn.length >= minPoints) queue.push(...cn);
      }
    };

    for (let i = 0; i < n; i++) {
      if (labels[i] !== -2) continue;
      const neighbors = regionQuery(i);
      if (neighbors.length < minPoints) {
        labels[i] = -1; // noise
      } else {
        expandCluster(i, neighbors);
        clusterId++;
      }
    }
    return labels;
  }
}
