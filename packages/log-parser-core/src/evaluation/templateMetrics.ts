/**
 * TA-Eval-Rep conformant template metrics.
 *
 * This module is the single source of truth for every accuracy number the
 * project reports. Its semantics are a line-by-line port of the evaluator used
 * by Loghub-2.0 (ISSTA 2024) and by all recent log-parsing SOTA papers:
 *
 * | Metric | Upstream source                                                |
 * |--------|----------------------------------------------------------------|
 * | GA     | loghub-2.0 `benchmark/logparser/utils/evaluator.py::get_accuracy` |
 * | FGA    | same function (PGA/RGA harmonic mean)                          |
 * | PTA    | `evaluation/utils/template_level_analysis.py::evaluate_template_level` |
 * | RTA    | same                                                           |
 * | FTA    | same (PTA/RTA harmonic mean)                                   |
 * | PA     | `evaluation/utils/PA_calculator.py::calculate_parsing_accuracy` |
 *
 * Why this matters: GA answers "did the parser put logs of the same oracle
 * template into the same group, and that group into nothing else?" while PA/FTA
 * answer "is the template *string* right?". GA alone can be 100% while FTA is
 * 51.7% (Drain on Apache, Loghub-2.0). Reporting a single number is therefore
 * not scientific; every report must carry all six.
 *
 * Divergence from the previous implementation (kept in git history):
 *   - PTA/RTA/FTA were computed with a token-alignment heuristic, which made
 *     RTA === PTA and therefore FTA === PTA by construction. FTA is now a
 *     genuine template-level F1 over distinct template strings.
 *   - GA/FGA used a maximum-overlap matching that tolerated partial groups and
 *     systematically inflated the score.
 *
 * Differential validation: `tests/evaluation/templateMetrics.differential.test.ts`
 * replays 48 golden cases produced by the Python reference transcription in
 * `benchmark/validation/taevalrep_reference.py`.
 */

/** Result of evaluating one parse run. All ratios are in [0, 1]. */
export interface TemplateMetrics {
  /** Grouping Accuracy: share of lines whose oracle group is exactly reproduced. */
  readonly ga: number;
  /** F1 Grouping Accuracy: harmonic mean of template-level grouping precision/recall. */
  readonly fga: number;
  /** Parsing Accuracy: share of lines whose final template string equals the oracle string. */
  readonly pa: number;
  /** Template precision: share of distinct parsed templates that are exactly right. */
  readonly pta: number;
  /** Template recall: share of oracle templates that were exactly recovered. */
  readonly rta: number;
  /** Template F1: harmonic mean of PTA and RTA. */
  readonly fta: number;
  /** Number of lines belonging to a perfectly reproduced oracle group. */
  readonly accurateEvents: number;
  /** Number of oracle templates whose group was perfectly reproduced. */
  readonly accurateTemplates: number;
  /** Number of distinct parsed templates that exactly equal their oracle template. */
  readonly correctParsedTemplates: number;
  /** Number of evaluated lines. */
  readonly totalLines: number;
  /** Number of distinct oracle templates. */
  readonly groundTruthTemplates: number;
  /** Number of distinct parsed templates. */
  readonly parsedTemplates: number;
}

/** Thrown when the two input sequences are not aligned one-to-one. */
export class TemplateMetricsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateMetricsInputError';
  }
}

function harmonicMean(a: number, b: number): number {
  return a === 0 && b === 0 ? 0 : (2 * (a * b)) / (a + b);
}

/**
 * Compute the full TA-Eval-Rep metric suite.
 *
 * @param groundTruth - Oracle template string per line, in log order.
 * @param parsed - Parsed template string per line, aligned with `groundTruth`.
 * @throws {TemplateMetricsInputError} when the arrays have different lengths.
 */
export function computeTemplateMetrics(
  groundTruth: readonly string[],
  parsed: readonly string[],
): TemplateMetrics {
  if (groundTruth.length !== parsed.length) {
    throw new TemplateMetricsInputError(
      `ground truth and parsed sequences must be aligned: ${groundTruth.length} vs ${parsed.length}`,
    );
  }

  const totalLines = groundTruth.length;
  if (totalLines === 0) {
    return {
      ga: 0,
      fga: 0,
      pa: 0,
      pta: 0,
      rta: 0,
      fta: 0,
      accurateEvents: 0,
      accurateTemplates: 0,
      correctParsedTemplates: 0,
      totalLines: 0,
      groundTruthTemplates: 0,
      parsedTemplates: 0,
    };
  }

  // ── Grouping pass ───────────────────────────────────────────────
  const groundTruthGroups = new Map<string, number[]>();
  const parsedCounts = new Map<string, number>();

  for (let i = 0; i < totalLines; i++) {
    const gt = groundTruth[i]!;
    const group = groundTruthGroups.get(gt);
    if (group) group.push(i);
    else groundTruthGroups.set(gt, [i]);

    const parsedTemplate = parsed[i]!;
    parsedCounts.set(parsedTemplate, (parsedCounts.get(parsedTemplate) ?? 0) + 1);
  }

  let accurateEvents = 0;
  let accurateTemplates = 0;
  for (const indices of groundTruthGroups.values()) {
    let parsedTemplateForGroup: string | undefined;
    let sharedByWholeGroup = true;

    for (const idx of indices) {
      const parsedTemplate = parsed[idx]!;
      if (parsedTemplateForGroup === undefined) {
        parsedTemplateForGroup = parsedTemplate;
      } else if (parsedTemplateForGroup !== parsedTemplate) {
        sharedByWholeGroup = false;
        break;
      }
    }

    if (!sharedByWholeGroup) continue;

    // The parsed group must not contain lines of any other oracle template.
    if (parsedCounts.get(parsedTemplateForGroup!) !== indices.length) continue;

    accurateEvents += indices.length;
    accurateTemplates += 1;
  }

  const ga = accurateEvents / totalLines;
  const nParsedTemplates = parsedCounts.size;
  const nGroundTruthTemplates = groundTruthGroups.size;
  const pga = accurateTemplates / nParsedTemplates;
  const rga = accurateTemplates / nGroundTruthTemplates;
  const fga = harmonicMean(pga, rga);

  // ── Template pass ───────────────────────────────────────────────
  const parsedGroups = new Map<string, Set<string>>();
  for (let i = 0; i < totalLines; i++) {
    const parsedTemplate = parsed[i]!;
    const oracleSet = parsedGroups.get(parsedTemplate);
    if (oracleSet) oracleSet.add(groundTruth[i]!);
    else parsedGroups.set(parsedTemplate, new Set([groundTruth[i]!]));
  }

  let correctParsedTemplates = 0;
  for (const [parsedTemplate, oracleSet] of parsedGroups) {
    if (oracleSet.size === 1 && oracleSet.has(parsedTemplate)) correctParsedTemplates += 1;
  }

  const pta = correctParsedTemplates / nParsedTemplates;
  const rta = correctParsedTemplates / nGroundTruthTemplates;
  const fta = harmonicMean(pta, rta);

  // ── Per-line pass ───────────────────────────────────────────────
  let correctLines = 0;
  for (let i = 0; i < totalLines; i++) {
    if (groundTruth[i] === parsed[i]) correctLines += 1;
  }
  const pa = correctLines / totalLines;

  return {
    ga,
    fga,
    pa,
    pta,
    rta,
    fta,
    accurateEvents,
    accurateTemplates,
    correctParsedTemplates,
    totalLines,
    groundTruthTemplates: nGroundTruthTemplates,
    parsedTemplates: nParsedTemplates,
  };
}

/**
 * Aggregate a metric report over several datasets.
 *
 * Averaging per-dataset ratios (macro average) is what the literature reports,
 * because datasets differ in size by three orders of magnitude; a micro average
 * would be dominated by Thunderbird and Hide the long-tail systems.
 */
export function macroAverage(reports: readonly TemplateMetrics[]): TemplateMetrics {
  if (reports.length === 0) {
    return computeTemplateMetrics([], []);
  }
  const sum = (pick: (r: TemplateMetrics) => number): number =>
    reports.reduce((acc, r) => acc + pick(r), 0) / reports.length;

  return {
    ga: sum((r) => r.ga),
    fga: sum((r) => r.fga),
    pa: sum((r) => r.pa),
    pta: sum((r) => r.pta),
    rta: sum((r) => r.rta),
    fta: sum((r) => r.fta),
    accurateEvents: sum((r) => r.accurateEvents),
    accurateTemplates: sum((r) => r.accurateTemplates),
    correctParsedTemplates: sum((r) => r.correctParsedTemplates),
    totalLines: sum((r) => r.totalLines),
    groundTruthTemplates: sum((r) => r.groundTruthTemplates),
    parsedTemplates: sum((r) => r.parsedTemplates),
  };
}
