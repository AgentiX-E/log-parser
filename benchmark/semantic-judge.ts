/**
 * Semantic position adjudication experiment.
 *
 * Doc 78 measured that the remaining gap is not a missing mechanism: 1,978 of the
 * 3,011 wrong lines sit in a `shape` family a one-wildcard-per-token parser cannot
 * reach, and the top prizes are annotation conventions or single-observation
 * semantic literals. The only legitimate lever is a semantic judge that classifies
 * *positions* — constant event text or variable value — instead of rewriting whole
 * templates, which was measured earlier at +0.12pp inside the noise band for +42.6%
 * tokens and removed.
 *
 * This harness answers one decision question, at bounded cost: if a model is handed
 * a wrong template family and its own member lines, and returns only the indexes it
 * reads as variables, how much macro FTA would applying those decisions win? The
 * families are selected with the oracle on purpose: this is an upper-bound capability
 * probe ("can position classification help at all?"), not a shipped mechanism. A
 * production selector would have to identify candidate families without the oracle,
 * which is only worth designing if this probe clears the bar.
 */

import {
  computeTemplateMetrics,
  estimateCost,
  normalizeSuspectIndices,
  normalizeVariablePositions,
  tokensOf,
  type IPositionAdjudicator,
  type PositionAdjudicationRequest,
  type PositionAdjudicationResult,
  type TemplateMetrics,
} from '@agentix-e/log-parser-core';

/** Decision threshold on the shared 14-corpus FTA (engine baseline 82.94). */
export const SEMANTIC_FTA_TARGET = 0.835;

/** One wrong template family: its template, member lines and sample lines sent to the model. */
export interface PositionFamily {
  readonly dataset: string;
  readonly template: string;
  /** Zero-based line indexes in the corpus that carry this produced template. */
  readonly lineIndexes: readonly number[];
  /** Up to three distinct member lines sent as examples. */
  readonly samples: readonly string[];
}

/** Corpus input the selector and scorer share. */
export interface SemanticCorpus {
  readonly dataset: string;
  readonly lines: readonly string[];
  readonly oracle: readonly string[];
  readonly parsed: readonly string[];
}

/** Which candidate families a selector hands to the model. */
export type SelectorMode = 'probe' | 'blind' | 'rare' | 'convention';

/**
 * Maximum member lines for the `rare` selector.
 *
 * Deterministic evidence is weakest on events seen a handful of times: there is no
 * count to tell a literal from a value. Every wrong family in the 16 corpora has at
 * most sixteen lines, while the families a blind pass damages are the large ones.
 */
export const RARE_FAMILY_LIMIT = 3;

/** Families selected from one corpus, plus why the rest were skipped. */
export interface FamilySelection {
  readonly families: readonly PositionFamily[];
  /** All produced templates in the corpus. */
  readonly totalFamilies: number;
  /** Groups whose produced template differs from at least one oracle line. */
  readonly wrongFamilies: number;
  /** Candidate groups skipped because a token was embedded or widths disagreed. */
  readonly ineligibleFamilies: number;
}

function templateTokens(template: string): string[] {
  const trimmed = template.trim();
  return trimmed.length === 0 ? [] : trimmed.split(/\s+/);
}

/**
 * Whether a produced token can be reconstructed by a position decision.
 *
 * A whole `<*>` placeholder is one token a decision can classify, and a literal
 * without placeholder characters is one token a decision can widen. A token that
 * embeds a placeholder (`environment:<*>`) would need a sub-token decision, so the
 * family is skipped rather than edited at the wrong granularity.
 */
function reconstructable(token: string): boolean {
  return token === '<*>' || !token.includes('<');
}

/**
 * Pick the answerable wrong families of one corpus.
 *
 * A family qualifies when its members line up token-for-token with its template
 * and every token is reconstructable. Member lines that disagree in width are not
 * adjudicated: a token-index decision has no meaning across different widths.
 */
export function selectFamilies(
  corpus: SemanticCorpus,
  mode: SelectorMode = 'probe',
): FamilySelection {
  const groups = new Map<string, number[]>();
  for (let index = 0; index < corpus.parsed.length; index++) {
    const template = corpus.parsed[index]!;
    const group = groups.get(template);
    if (group === undefined) groups.set(template, [index]);
    else group.push(index);
  }

  const families: PositionFamily[] = [];
  let totalFamilies = 0;
  let wrongFamilies = 0;
  let ineligibleFamilies = 0;

  for (const [template, indexes] of groups) {
    totalFamilies += 1;
    const wrong = indexes.some((index) => corpus.oracle[index] !== template);
    if (wrong) wrongFamilies += 1;
    if (mode === 'probe' && !wrong) continue;
    if (mode === 'rare' && indexes.length > RARE_FAMILY_LIMIT) continue;

    const tokens = templateTokens(template);
    const aligned =
      tokens.length > 0 &&
      tokens.every(reconstructable) &&
      indexes.every((index) => tokensOf(corpus.lines[index]!).length === tokens.length);
    if (!aligned) {
      ineligibleFamilies += 1;
      continue;
    }

    const samples: string[] = [];
    for (const index of indexes) {
      const line = corpus.lines[index]!;
      if (!samples.includes(line)) samples.push(line);
      if (samples.length === 3) break;
    }
    families.push({ dataset: corpus.dataset, template, lineIndexes: indexes, samples });
  }

  return { families, totalFamilies, wrongFamilies, ineligibleFamilies };
}

/** Oracle-selected wrong families (the capability probe). */
export function selectWrongFamilies(corpus: SemanticCorpus): FamilySelection {
  return selectFamilies(corpus, 'probe');
}

/** Every eligible family, selected without reading the oracle (a shippable selector candidate). */
export function selectBlindFamilies(corpus: SemanticCorpus): FamilySelection {
  return selectFamilies(corpus, 'blind');
}

/** Eligible families seen at most {@link RARE_FAMILY_LIMIT} times (a low-evidence selector). */
export function selectRareFamilies(corpus: SemanticCorpus): FamilySelection {
  return selectFamilies(corpus, 'rare');
}

/**
 * Narrow a blind selection to the families a corpus-level convention audit named.
 *
 * The auditor returns indexes into the blind family list; invalid or duplicate
 * indexes are dropped, and the selection's own totals are preserved so a report
 * still shows how many families the corpus held.
 */
export function selectAuditedFamilies(
  selection: FamilySelection,
  suspectIndices: readonly number[],
): FamilySelection {
  const keep = new Set(normalizeSuspectIndices(suspectIndices, selection.families.length));
  const families = selection.families.filter((_, index) => keep.has(index));
  return {
    families,
    totalFamilies: selection.totalFamilies,
    wrongFamilies: selection.wrongFamilies,
    ineligibleFamilies: selection.ineligibleFamilies,
  };
}

/** Requests for one batch of families. */
export function buildPositionRequests(
  families: readonly PositionFamily[],
): PositionAdjudicationRequest[] {
  return families.map((family) => ({ template: family.template, samples: family.samples }));
}

/**
 * Apply one family's variable indexes and return the rebuilt template per line.
 *
 * Constants stay as the line spells them: a literal stays literal, and a `<*>`
 * the model calls constant is restored to the member's own token. Two members that
 * spell a constant differently therefore become two templates, which is how a
 * semantic split of `view` and `modify` is represented. Variables collapse to
 * `<*>`. Every output has the same token count as its input, so the gate is the
 * alignment already established by the selector.
 */
export function applyFamilyDecisions(
  family: PositionFamily,
  lines: readonly string[],
  variablePositions: readonly number[],
): { readonly templates: ReadonlyMap<number, string>; readonly changed: number } {
  const tokens = templateTokens(family.template);
  const variables = new Set(normalizeVariablePositions(variablePositions, tokens.length));
  const templates = new Map<number, string>();
  let changed = 0;

  for (const index of family.lineIndexes) {
    const lineTokens = tokensOf(lines[index]!);
    if (lineTokens.length !== tokens.length) {
      templates.set(index, family.template);
      continue;
    }
    const rebuilt = tokens
      .map((token, position) => {
        if (variables.has(position)) return '<*>';
        if (token === '<*>') return lineTokens[position]!;
        return token;
      })
      .join(' ');
    templates.set(index, rebuilt);
    if (rebuilt !== family.template) changed += 1;
  }

  return { templates, changed };
}

/** Flat metric triple used in macro summaries. */
export interface MetricTriple {
  readonly ga: number;
  readonly pa: number;
  readonly fta: number;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Macro average over a subset of corpora selected by name. */
export function macroOver(
  rows: readonly { readonly dataset: string; readonly metrics: TemplateMetrics }[],
  datasets?: readonly string[],
): MetricTriple {
  const selected =
    datasets === undefined ? rows : rows.filter((row) => datasets.includes(row.dataset));
  return {
    ga: mean(selected.map((row) => row.metrics.ga)),
    pa: mean(selected.map((row) => row.metrics.pa)),
    fta: mean(selected.map((row) => row.metrics.fta)),
  };
}

/** The fourteen Loghub-2.0 corpora the LLM-parser literature reports. */
export const SHARED_14: readonly string[] = [
  'HDFS',
  'Hadoop',
  'Spark',
  'OpenStack',
  'Zookeeper',
  'BGL',
  'HPC',
  'Thunderbird',
  'Linux',
  'Mac',
  'OpenSSH',
  'Apache',
  'HealthApp',
  'Proxifier',
];

/** One family the adjudicator changed, kept so a failed selector can be inspected. */
export interface FamilyEdit {
  /** The template the engine produced before adjudication. */
  readonly template: string;
  /** Validated variable positions the adjudicator returned. */
  readonly variables: readonly number[];
  /** Number of member lines whose template changed. */
  readonly changedLines: number;
  /** Distinct templates produced after the edit, in member order. */
  readonly after: readonly string[];
}

/** One corpus's before/after reading. */
export interface CorpusAdjudicationScore {
  readonly dataset: string;
  readonly before: TemplateMetrics;
  readonly after: TemplateMetrics;
  readonly wrongFamilies: number;
  readonly eligibleFamilies: number;
  readonly editedFamilies: number;
  readonly changedLines: number;
  /** Every family whose rebuilt template differs; absent or empty when nothing changed. */
  readonly edits?: readonly FamilyEdit[];
}

/** Cost summary of one adjudication run. */
export interface AdjudicationUsageSummary {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly calls: number;
  readonly totalLines: number;
  readonly usd: number;
  readonly priced: boolean;
}

/** One complete run over the selected corpora. */
export interface SemanticRunReport {
  readonly model: string;
  readonly run: number;
  readonly corpora: readonly CorpusAdjudicationScore[];
  readonly macro16: { readonly before: MetricTriple; readonly after: MetricTriple };
  readonly macro14: { readonly before: MetricTriple; readonly after: MetricTriple };
  readonly usage: AdjudicationUsageSummary;
  /** True when the after-macro clears {@link SEMANTIC_FTA_TARGET} on the 14 corpora. */
  readonly clearsTarget: boolean;
}

/** Batching options for {@link judgeFamilies}. */
export interface JudgeOptions {
  /** Families packed into one provider round-trip. Default 25. */
  readonly batchSize?: number;
}

/**
 * Call an adjudicator over families in batches and flatten the answers.
 *
 * Answers are aligned to requests by position in the batch, which is the contract
 * `IPositionAdjudicator` states. A short answer yields empty decisions for the
 * missing requests — every token constant — instead of borrowing a neighbour's.
 */
export async function judgeFamilies(
  adjudicator: IPositionAdjudicator,
  families: readonly PositionFamily[],
  options: JudgeOptions = {},
): Promise<{
  readonly decisions: readonly PositionAdjudicationResult[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly calls: number;
}> {
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const decisions: PositionAdjudicationResult[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let calls = 0;

  for (let offset = 0; offset < families.length; offset += batchSize) {
    const batch = families.slice(offset, offset + batchSize);
    const response = await adjudicator.adjudicatePositions(buildPositionRequests(batch));
    calls += 1;
    promptTokens += response.usage?.promptTokens ?? 0;
    completionTokens += response.usage?.completionTokens ?? 0;
    for (let index = 0; index < batch.length; index++) {
      decisions.push(response.results[index] ?? { variablePositions: [] });
    }
  }

  return { decisions, promptTokens, completionTokens, calls };
}

/** Score every corpus before and after the decisions were applied. */
export function scoreCorpora(
  corpora: readonly SemanticCorpus[],
  selections: readonly FamilySelection[],
  decisions: readonly PositionAdjudicationResult[],
): CorpusAdjudicationScore[] {
  const scores: CorpusAdjudicationScore[] = [];
  let familyCursor = 0;

  for (let corpusIndex = 0; corpusIndex < corpora.length; corpusIndex++) {
    const corpus = corpora[corpusIndex]!;
    const selection = selections[corpusIndex]!;
    const after = [...corpus.parsed];
    let editedFamilies = 0;
    let changedLines = 0;
    const edits: FamilyEdit[] = [];

    for (const family of selection.families) {
      const decision = decisions[familyCursor] ?? { variablePositions: [] };
      familyCursor += 1;
      const result = applyFamilyDecisions(family, corpus.lines, decision.variablePositions);
      if (result.changed > 0) {
        editedFamilies += 1;
        const distinct: string[] = [];
        for (const template of result.templates.values()) {
          if (!distinct.includes(template)) distinct.push(template);
        }
        edits.push({
          template: family.template,
          variables: normalizeVariablePositions(
            decision.variablePositions,
            templateTokens(family.template).length,
          ),
          changedLines: result.changed,
          after: distinct,
        });
      }
      changedLines += result.changed;
      for (const [index, template] of result.templates) after[index] = template;
    }

    scores.push({
      dataset: corpus.dataset,
      before: computeTemplateMetrics(corpus.oracle, corpus.parsed),
      after: computeTemplateMetrics(corpus.oracle, after),
      wrongFamilies: selection.wrongFamilies,
      eligibleFamilies: selection.families.length,
      editedFamilies,
      changedLines,
      edits,
    });
  }

  return scores;
}

/** Build one run report from scored corpora and usage counters. */
export function summarizeRun(
  model: string,
  run: number,
  scores: readonly CorpusAdjudicationScore[],
  usage: { promptTokens: number; completionTokens: number; calls: number },
): SemanticRunReport {
  const totalLines = scores.length * 2000;
  const cost = estimateCost({
    lines: totalLines,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    model,
  });
  const beforeRows = scores.map((score) => ({ dataset: score.dataset, metrics: score.before }));
  const afterRows = scores.map((score) => ({ dataset: score.dataset, metrics: score.after }));
  const macro14 = {
    before: macroOver(beforeRows, SHARED_14),
    after: macroOver(afterRows, SHARED_14),
  };

  return {
    model,
    run,
    corpora: scores,
    macro16: { before: macroOver(beforeRows), after: macroOver(afterRows) },
    macro14,
    usage: {
      promptTokens: cost.promptTokens,
      completionTokens: cost.completionTokens,
      totalTokens: cost.totalTokens,
      calls: usage.calls,
      totalLines,
      usd: cost.usd,
      priced: cost.priced,
    },
    clearsTarget: macro14.after.fta >= SEMANTIC_FTA_TARGET,
  };
}

/** Escape a template so a literal `|` cannot split a Markdown table cell. */
function tableCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const pp = (value: number): string => `${value * 100 >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;

/** Render a readable report for a list of runs (one or more repeats). */
export function renderSemanticReport(
  model: string,
  runs: readonly SemanticRunReport[],
  selector: SelectorMode = 'probe',
): string {
  const first = runs[0];
  if (first === undefined) return '# Semantic position adjudication\n\nNo runs recorded.\n';
  const lines: string[] = [];
  lines.push('# Semantic position adjudication', '');
  lines.push(`Model \`${model}\`. ${runs.length} run(s). Selector: \`${selector}\`.`);
  if (selector === 'probe') {
    lines.push(
      'Families are selected with the oracle: this is a capability probe, not a shipped selector.',
    );
  } else if (selector === 'rare') {
    lines.push(
      `Families are selected without the oracle: every aligned, reconstructable template seen at most ${RARE_FAMILY_LIMIT} times is adjudicated.`,
    );
  } else if (selector === 'convention') {
    lines.push(
      'Families are selected without the oracle: one whole-corpus template audit nominates suspicious families, then their positions are adjudicated.',
    );
  } else {
    lines.push(
      'Families are selected without the oracle: every aligned, reconstructable template is adjudicated.',
    );
  }
  lines.push('');
  lines.push('## Macro summary', '');
  lines.push(
    '| Run | 16-corpus FTA before | after | Δ | 14-corpus FTA before | after | Δ | PA after | GA after | tokens | USD | clears 83.5 |',
  );
  lines.push('|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|');
  for (const run of runs) {
    lines.push(
      `| ${run.run} | ${pct(run.macro16.before.fta)} | ${pct(run.macro16.after.fta)} | ${pp(run.macro16.after.fta - run.macro16.before.fta)} | ` +
        `${pct(run.macro14.before.fta)} | ${pct(run.macro14.after.fta)} | ${pp(run.macro14.after.fta - run.macro14.before.fta)} | ` +
        `${pct(run.macro14.after.pa)} | ${pct(run.macro14.after.ga)} | ${run.usage.totalTokens} | ` +
        `${run.usage.usd.toFixed(4)} | ${run.clearsTarget ? 'yes' : 'no'} |`,
    );
  }
  lines.push('', '## Per corpus (first run)', '');
  lines.push(
    '| Dataset | Wrong | Eligible | Edited | Lines | FTA before | FTA after | ΔFTA | PA after |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const score of first.corpora) {
    lines.push(
      `| ${score.dataset} | ${score.wrongFamilies} | ${score.eligibleFamilies} | ${score.editedFamilies} | ` +
        `${score.changedLines} | ${pct(score.before.fta)} | ${pct(score.after.fta)} | ` +
        `${pp(score.after.fta - score.before.fta)} | ${pct(score.after.pa)} |`,
    );
  }
  const edits = first.corpora.flatMap((score) =>
    (score.edits ?? []).map((edit) => ({ dataset: score.dataset, edit })),
  );
  if (edits.length > 0) {
    lines.push('', '## Edited families (first run)', '');
    lines.push('| Dataset | Lines | Variables | Before | After |');
    lines.push('|---|---:|---|---|---|');
    for (const { dataset, edit } of edits) {
      const before = tableCell(edit.template);
      const after = tableCell(edit.after.join(' / '));
      lines.push(
        `| ${dataset} | ${edit.changedLines} | ${edit.variables.join(',')} | ${before} | ${after} |`,
      );
    }
  }
  lines.push('', `Calls: ${first.usage.calls}; lines: ${first.usage.totalLines}.`, '');
  return `${lines.join('\n')}\n`;
}
