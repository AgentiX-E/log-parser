/**
 * Paired corpus-level bootstrap confidence intervals and exact sign-flip tests
 * for macro-average deltas.
 *
 * A macro average over 14 or 16 corpora is a point estimate: "+0.43pp FTA" does
 * not say whether the sign survives resampling the corpora. A journal reviewer
 * will ask for the interval, and a bootstrap over *paired* corpus deltas answers
 * it without pretending the corpora are independent samples of lines: each
 * corpus contributes one paired difference (engine minus competitor), and the
 * resampling unit is the corpus itself.
 *
 * The sign-flip test is exact (all 2^n sign assignments) for n <= 20, which
 * covers both the 14-corpus VarParser denominator and the 16-corpus SCOPE
 * denominator, so no Monte-Carlo error enters the p-value. Both procedures are
 * deterministic: the bootstrap uses a seeded PRNG so two runs on the same
 * artefact produce identical intervals down to the last bit.
 */

/** Options controlling the bootstrap resampling. */
export interface BootstrapOptions {
  /** Number of resamples; must be a positive integer. */
  readonly iterations?: number;
  /** PRNG seed; the same seed reproduces the same interval. */
  readonly seed?: number;
  /** Two-sided significance level used for the percentile interval. */
  readonly alpha?: number;
}

/** One bootstrap interval with its exact paired sign-flip p-value. */
export interface PairedInterval {
  /** Number of paired corpus observations. */
  readonly observations: number;
  /** Observed mean of the paired deltas. */
  readonly observed: number;
  /** Lower percentile bound of the confidence interval. */
  readonly ciLow: number;
  /** Upper percentile bound of the confidence interval. */
  readonly ciHigh: number;
  /** Number of bootstrap resamples. */
  readonly iterations: number;
  /** Seed used for the resampling. */
  readonly seed: number;
  /** Significance level of the interval. */
  readonly alpha: number;
  /** Exact two-sided sign-flip p-value. */
  readonly pValue: number;
}

/** One paired corpus row carrying both metric deltas. */
export interface PairedRow {
  readonly ftaDelta: number;
  readonly paDelta: number;
}

/** Both metrics for one comparison (engine minus one competitor). */
export interface PairedComparison {
  readonly corpora: number;
  readonly fta: PairedInterval;
  readonly pa: PairedInterval;
}

/** Both competitor comparisons used by the evaluation documents. */
export interface PairedBootstrapReport {
  readonly varparser: PairedComparison;
  readonly scope: PairedComparison;
}

export const DEFAULT_ITERATIONS = 10_000;
export const DEFAULT_SEED = 20261217;
export const DEFAULT_ALPHA = 0.05;

/** Exact enumeration of sign assignments is feasible up to this corpus count. */
export const MAX_EXACT_SIGN_FLIP = 20;

/** Small, fast, seedable 32-bit PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Exact two-sided paired sign-flip p-value.
 *
 * Holds the observed absolute mean fixed and enumerates all 2^n ways of
 * flipping the sign of each corpus delta. The p-value is the share of
 * assignments whose absolute mean is at least as large as the observed one.
 */
export function exactSignFlipPValue(deltas: readonly number[]): number {
  const n = deltas.length;
  if (n === 0) throw new Error('exact sign-flip test needs at least one corpus');
  if (n > MAX_EXACT_SIGN_FLIP) {
    throw new Error(
      `exact sign-flip test supports at most ${MAX_EXACT_SIGN_FLIP} corpora, got ${n}`,
    );
  }

  let total = 0;
  for (const delta of deltas) total += delta;
  const observed = Math.abs(total / n);
  const assignments = 1 << n;
  let extreme = 0;

  for (let mask = 0; mask < assignments; mask += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const delta = deltas[i]!;
      sum += (mask & (1 << i)) === 0 ? delta : -delta;
    }
    if (Math.abs(sum / n) >= observed - 1e-12) extreme += 1;
  }

  return extreme / assignments;
}

/** Validate and normalize bootstrap options. */
function resolveOptions(options: BootstrapOptions): Required<BootstrapOptions> {
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const seed = options.seed ?? DEFAULT_SEED;
  const alpha = options.alpha ?? DEFAULT_ALPHA;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new Error(`iterations must be a positive integer, got ${iterations}`);
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new Error(`alpha must be strictly between 0 and 1, got ${alpha}`);
  }
  if (!Number.isInteger(seed)) {
    throw new Error(`seed must be an integer, got ${seed}`);
  }
  return { iterations, seed, alpha };
}

/**
 * Percentile bootstrap over paired corpus deltas.
 *
 * Resamples n corpora with replacement, computes the mean delta of the resample,
 * and takes the `alpha/2` and `1 - alpha/2` percentiles. The observed mean is
 * returned beside the interval so a reader never has to recompute it.
 */
export function bootstrapInterval(
  deltas: readonly number[],
  options: BootstrapOptions = {},
): PairedInterval {
  if (deltas.length === 0) throw new Error('bootstrap needs at least one corpus');
  const { iterations, seed, alpha } = resolveOptions(options);
  const n = deltas.length;
  let sum = 0;
  for (const delta of deltas) sum += delta;
  const observed = sum / n;

  const rng = mulberry32(seed);
  const means = new Array<number>(iterations);
  for (let b = 0; b < iterations; b += 1) {
    let resampleSum = 0;
    for (let i = 0; i < n; i += 1) {
      resampleSum += deltas[Math.floor(rng() * n)]!;
    }
    means[b] = resampleSum / n;
  }
  means.sort((a, b) => a - b);

  const lowIndex = Math.min(iterations - 1, Math.floor((alpha / 2) * iterations));
  const highIndex = Math.max(
    0,
    Math.min(iterations - 1, Math.ceil((1 - alpha / 2) * iterations) - 1),
  );

  return {
    observations: n,
    observed,
    ciLow: means[lowIndex]!,
    ciHigh: means[highIndex]!,
    iterations,
    seed,
    alpha,
    pValue: exactSignFlipPValue(deltas),
  };
}

/** Run the bootstrap and sign-flip test on FTA and PA paired deltas together. */
export function pairedComparison(
  rows: readonly PairedRow[],
  options: BootstrapOptions = {},
): PairedComparison {
  if (rows.length === 0) throw new Error('paired comparison needs at least one corpus');
  return {
    corpora: rows.length,
    fta: bootstrapInterval(
      rows.map((row) => row.ftaDelta),
      options,
    ),
    pa: bootstrapInterval(
      rows.map((row) => row.paDelta),
      options,
    ),
  };
}

const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const pp = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;

/**
 * Render the statistical evidence block as a Markdown table.
 *
 * The table carries the interval and the exact p-value for both metrics of both
 * comparisons, plus a plain-language verdict so the sign of the evidence cannot
 * be misread as "significant" when the interval crosses zero.
 */
export function renderPairedBootstrapMarkdown(report: PairedBootstrapReport): string {
  const lines: string[] = [
    '## Paired corpus-level bootstrap and exact sign-flip test',
    '',
    'Resampling unit: corpus (paired, engine minus competitor). ' +
      'Interval: percentile bootstrap; p-value: exact two-sided sign-flip test over all 2^n sign assignments.',
    '',
    '| Comparison | Corpora | Metric | Observed | 95% CI | p (exact sign-flip) | 95% CI excludes 0 |',
    '| --- | ---: | --- | ---: | --- | ---: | :---: |',
  ];

  const comparisons: Array<[string, PairedComparison]> = [
    ['VarParser', report.varparser],
    ['SCOPE', report.scope],
  ];

  for (const [name, comparison] of comparisons) {
    for (const [metric, interval] of [
      ['FTA', comparison.fta],
      ['PA', comparison.pa],
    ] as const) {
      const excludesZero = interval.ciLow > 0 || interval.ciHigh < 0;
      lines.push(
        `| ${name} | ${comparison.corpora} | ${metric} | ${pp(interval.observed)} | ` +
          `[${pp(interval.ciLow)}, ${pp(interval.ciHigh)}] | ${interval.pValue.toFixed(4)} | ` +
          `${excludesZero ? 'yes' : 'no'} |`,
      );
    }
  }

  lines.push(
    '',
    '_A leading point estimate whose interval includes zero is directional evidence, not a ' +
      'significance claim; the table reports both rather than choosing one._',
  );
  return lines.join('\n');
}

/** Format an observed percentage for callers that need the same rounding as the docs. */
export function formatPercent(value: number): string {
  return pct(value);
}
