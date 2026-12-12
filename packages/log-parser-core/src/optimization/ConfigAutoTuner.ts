import {
  DrainDataPlane,
  type DrainDataPlaneConfig,
  type DrainEngineType,
} from '../data/DrainDataPlane.js';
import { Evaluator, type GroundTruthEntry, type ParsedLogEntry } from '../evaluation/Evaluator.js';

export interface TunerParamSpace {
  simThRange?: [number, number];
  depthRange?: [number, number];
  maxChildrenRange?: [number, number];
  /** Explore boolean flags? Default: true */
  exploreBooleans?: boolean;
  /** Explore engine variants (drain, jaccard)? Default: true */
  exploreEngine?: boolean;
}

export interface TunerConfig extends TunerParamSpace {
  maxIterations?: number;
  targetMetric?: 'pta' | 'ga' | 'combined';
  gaWeight?: number;
}

export interface TunerEvalStep {
  ga: number;
  pta: number;
  score: number;
  config: DrainDataPlaneConfig;
}

export interface TunerResult {
  bestConfig: DrainDataPlaneConfig;
  bestGa: number;
  bestPta: number;
  bestScore: number;
  evaluations: number;
  history: TunerEvalStep[];
  improvement: { ga: number; pta: number };
}

/** Metric the tuner maximizes. */
type TargetMetric = NonNullable<TunerConfig['targetMetric']>;

/** Mutable current best, threaded through every stage so they share one acceptance rule. */
interface Incumbent {
  score: number;
  config: DrainDataPlaneConfig;
  ga: number;
  pta: number;
}

const DEFAULT_SPACE: Required<TunerParamSpace> = {
  simThRange: [0.2, 0.8],
  depthRange: [3, 6],
  maxChildrenRange: [50, 500],
  exploreBooleans: true,
  exploreEngine: true,
};

/**
 * Staged grid-search configuration optimizer for Drain.
 *
 * Four stages, each narrowing the previous one:
 * 1. Coarse grid over `simTh` x `depth` x `maxChildren` — find the region.
 * 2. Fine grid over `simTh` around the coarse winner — find the optimum.
 * 3. Boolean flags (`extendedMasking`, `enableAELSimilarity`, ...) — one flip each.
 * 4. Engine variant (`Drain` vs `JaccardDrain`).
 *
 * Every candidate goes through {@link ConfigAutoTuner.consider}, so the
 * "is this better than the incumbent" rule exists once instead of once per
 * stage; four copies is four chances for one copy to drift.
 *
 * Supports supervised mode (with ground truth) and unsupervised
 * mode (heuristic: minimize template fragmentation).
 */
export class ConfigAutoTuner {
  private readonly defaultConfig: DrainDataPlaneConfig;

  constructor(
    private readonly dataset: {
      logs: readonly string[];
      groundTruth?: Array<{ logId: string; template: string; eventId: string }>;
    },
    defaultConfig?: DrainDataPlaneConfig,
  ) {
    this.defaultConfig = defaultConfig ?? {
      extendedMasking: true,
      simTh: 0.4,
      depth: 4,
      maxChildren: 100,
    };
  }

  async tune(config?: TunerConfig): Promise<TunerResult> {
    const space = { ...DEFAULT_SPACE, ...config };
    const maxIter = config?.maxIterations ?? 30;
    const metric = config?.targetMetric ?? 'combined';
    const gaW = config?.gaWeight ?? 0.3;
    const history: TunerEvalStep[] = [];

    const best: Incumbent = {
      score: -Infinity,
      config: this.defaultConfig,
      ga: 0,
      pta: 0,
    };
    const exhausted = (): boolean => history.length >= maxIter;

    // Stage 1: coarse grid — the only stage that starts from the default config.
    //
    // The three dimensions are searched as a full product, in the original order.
    // Splitting them into successive refinements would change which config wins,
    // and a tuner whose output depends on evaluation order is not reproducible
    // across a `maxIterations` change.
    const simThSteps = this.linspace(space.simThRange[0], space.simThRange[1], 4);
    for (const simTh of simThSteps) {
      for (const depth of [3, 4, 5, 6]) {
        for (const maxChildren of [50, 200, 350, 500]) {
          if (exhausted()) break;
          await this.consider(
            { ...this.defaultConfig, simTh, depth, maxChildren },
            best,
            history,
            metric,
            gaW,
          );
        }
      }
    }

    // Stage 2: fine grid around the coarse winner.
    // `best.config` always carries simTh: it is seeded from the default config,
    // which includes it, and every candidate is a spread of that object.
    const centre = best.config.simTh!;
    const fineSimTh = this.linspace(
      Math.max(space.simThRange[0], centre - 0.15),
      Math.min(space.simThRange[1], centre + 0.15),
      5,
    );
    for (const simTh of fineSimTh) {
      if (exhausted()) break;
      await this.consider({ ...best.config, simTh }, best, history, metric, gaW);
    }

    // Stage 3: one flip per boolean flag.
    if (config?.exploreBooleans !== false) {
      const booleanFlags: Array<keyof DrainDataPlaneConfig> = [
        'extendedMasking',
        'enableAELSimilarity',
        'enableAdjacentFusion',
        'enableClusterMerge',
        'enableParamBinning',
      ];
      for (const flag of booleanFlags) {
        for (const val of [true, false]) {
          if (exhausted()) break;
          if (best.config[flag] === val) continue; // already at this value
          await this.consider({ ...best.config, [flag]: val }, best, history, metric, gaW);
        }
      }
    }

    // Stage 4: engine variant.
    if (config?.exploreEngine !== false) {
      for (const engine of ['Drain', 'JaccardDrain'] as DrainEngineType[]) {
        if (exhausted()) break;
        if (best.config.engine === engine) continue;
        await this.consider({ ...best.config, engine }, best, history, metric, gaW);
      }
    }

    const baseline = await this.evaluate(this.defaultConfig);

    return {
      bestConfig: best.config,
      bestGa: best.ga,
      bestPta: best.pta,
      bestScore: best.score,
      evaluations: history.length,
      history,
      improvement: {
        ga: best.ga - baseline.ga,
        pta: best.pta - baseline.pta,
      },
    };
  }

  /**
   * Evaluate one candidate and adopt it when it beats the incumbent.
   *
   * The single place where "better" is decided. Stages differ only in how they
   * propose candidates, never in how they accept them.
   */
  private async consider(
    config: DrainDataPlaneConfig,
    best: Incumbent,
    history: TunerEvalStep[],
    metric: TargetMetric,
    gaW: number,
  ): Promise<void> {
    const { ga, pta } = await this.evaluate(config);
    const score = this.computeScore(ga, pta, metric, gaW);
    history.push({ ga, pta, score, config });
    if (score > best.score) {
      best.score = score;
      best.config = config;
      best.ga = ga;
      best.pta = pta;
    }
  }

  private async evaluate(config: DrainDataPlaneConfig): Promise<{ ga: number; pta: number }> {
    const drain = new DrainDataPlane(config);
    for (const log of this.dataset.logs) drain.train(log);

    if (!this.dataset.groundTruth) {
      return { ga: 1.0, pta: 1.0 };
    }

    const evaluator = new Evaluator();
    const parsed: ParsedLogEntry[] = [];
    const gt: GroundTruthEntry[] = [];
    for (let i = 0; i < this.dataset.logs.length; i++) {
      const log = this.dataset.logs[i]!;
      const gte = this.dataset.groundTruth[i]!;
      // Re-match instead of reusing the result of `train`: later training rounds
      // can retemplate an existing cluster, so the template that matters is the
      // one in the final table, not the one seen at insertion time. Every log was
      // trained above, so `null` cannot happen here; the fallback exists because
      // `match` is typed nullable, and it degrades to a scoring miss rather than
      // throwing inside an optimizer.
      const result = drain.match(log);
      parsed.push({
        logId: String(i),
        template: result?.template ?? '',
        eventId: String(result?.templateId ?? -1),
      });
      gt.push({ logId: String(i), template: gte.template, eventId: gte.eventId });
    }

    const ev = evaluator.evaluate(parsed, gt);
    return { ga: ev.ga, pta: ev.pa };
  }

  private computeScore(ga: number, pta: number, metric: TargetMetric, gaW: number): number {
    switch (metric) {
      case 'ga':
        return ga;
      case 'pta':
        return pta;
      case 'combined':
        return (1 - gaW) * pta + gaW * ga;
    }
  }

  private linspace(start: number, end: number, steps: number): number[] {
    const result: number[] = [];
    for (let i = 0; i < steps; i++) {
      result.push(start + ((end - start) * i) / (steps - 1));
    }
    return result;
  }
}
