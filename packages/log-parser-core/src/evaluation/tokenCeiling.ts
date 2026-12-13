/**
 * The ceiling an annotation sets.
 *
 * Every parser this project scores is a *line-preserving* one: it answers with a
 * template that is built from the line it was given. Every character of the line
 * ends up either in a literal or inside a wildcard; no character is invented, and
 * none is dropped. That is the product's claim, and it is also the only claim the
 * published oracle lets a parser make.
 *
 * Within that class there is still a spectrum, and the spectrum is what this module
 * measures: a wildcard may absorb one token (`uid=0` → `uid=<*>`) or a run of them
 * (`0 bytes sent,` → `<*>,`, `blk_1 blk_2 blk_3` → `<*>`). A parser that only ever
 * replaces one token with one wildcard is strictly weaker than one that can also
 * collapse a run, and the annotations use both. So the question this module answers
 * is the strongest one that still describes this class:
 *
 * > can the line's tokens be cut into contiguous spans, one span per oracle token,
 * > such that every literal is kept and every wildcard covers text the line has?
 *
 * When the answer is no, the annotation dropped or reordered text, and no
 * line-preserving parser can score the line. When it is yes, the line is achievable
 * and any distance from it is a missing mechanism rather than a bad target.
 *
 * Two ways a line can be infeasible:
 *
 * - **shape** — the oracle token count differs from the line's and no span
 *   alignment exists: the annotator dropped or joined text (`… at Mon Dec 13
 *   00:29:15 2006` annotated as `at <*>:<*>:<*>`, where the `:` is not in the line).
 * - **literal** — same token count, but a template token is a literal the line does
 *   not have at that position.
 *
 * A *template* is feasible only when every line in its group is feasible, because
 * the same string has to be produced for all of them.
 *
 * What the number means: `lineCeiling` is the highest `PA` a line-preserving parser
 * can reach on that corpus and `templateCeiling` the same statement for grouping.
 * The gap between it and the score is the only headroom a mechanism can win, and it
 * separates "we are behind" from "the target is not there" — the first thing to
 * compute before promising an improvement.
 *
 * What it does not mean: the ceiling is not a promise. A parser that invents text an
 * LLM-derived template can — is outside the class, which is why the systems ahead of
 * this one on FTA pay per call. The bound is the right question here because the
 * product's claim is that a template describes the line it came from.
 */

/** A whole-token placeholder: `<IP>`, `<*>`. */
const WHOLE_PLACEHOLDER = /^<[A-Za-z_*]+>$/;

/** A placeholder span anywhere in a token: `uid=<NUM>`, `'<*>'`, `<*>:<*>`. */
const EMBEDDED_PLACEHOLDER = /<[A-Za-z_*]+>/g;

/** The same question, without the state a `g` regex carries between calls. */
const HAS_PLACEHOLDER = /<[A-Za-z_*]+>/;

/** One corpus's answer. */
export interface TokenCeiling {
  /** Lines scored. */
  readonly lines: number;
  /** Lines whose oracle template a line-preserving parser could emit. */
  readonly feasibleLines: number;
  /** Infeasible lines whose oracle cannot be laid over the line's own tokens. */
  readonly shapeBoundLines: number;
  /** Infeasible lines with the same token count whose literal differs. */
  readonly literalBoundLines: number;
  /** `feasibleLines / lines` — the PA ceiling. */
  readonly lineCeiling: number;
  /** Oracle templates scored. */
  readonly templates: number;
  /** Oracle templates whose every line is feasible. */
  readonly feasibleTemplates: number;
  /** `feasibleTemplates / templates` — the group ceiling. */
  readonly templateCeiling: number;
}

/**
 * Why one line is infeasible.
 *
 * `null` means a line-preserving parser could have produced its template.
 */
export type LineBound = 'shape' | 'literal' | null;

/**
 * Which parser class the ceiling is computed for.
 *
 * - `token` — a wildcard replaces exactly one of the line's tokens. This is the
 *   weaker class, and the one a template miner that never merges tokens lives in.
 * - `run` — a wildcard may also collapse a contiguous run (`0 bytes sent,` → `<*>,`),
 *   which is what a masking rule that spans whitespace already does and what the
 *   annotations themselves use.
 *
 * Both are reported because the difference between them *is* the value of a
 * collapse mechanism: a corpus where the two ceilings are far apart has headroom
 * that no amount of token-level typing can reach.
 */
export type CeilingMode = 'token' | 'run';

/** Split a message the way every parser scored by the benchmark does. */
export function tokensOf(text: string): string[] {
  const trimmed = text.trim();
  return trimmed.length === 0 ? [] : trimmed.split(/\s+/);
}

/** Escape a literal so it can be embedded in an anchored alternation. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A regex matching every span a template token can stand for.
 *
 * A template token with no placeholder is a literal and matches only itself. A
 * placeholder stands for one or more characters *of the joined span*, which is what
 * lets `<*>,` cover `0 bytes sent,` — the collapse the annotation itself uses.
 */
function tokenPattern(templateToken: string): RegExp {
  if (WHOLE_PLACEHOLDER.test(templateToken)) return /^.+$/s;
  const body: string[] = [];
  let cursor = 0;
  for (const match of templateToken.matchAll(EMBEDDED_PLACEHOLDER)) {
    body.push(escapeRegExp(templateToken.slice(cursor, match.index)));
    body.push('.+');
    cursor = match.index + match[0].length;
  }
  body.push(escapeRegExp(templateToken.slice(cursor)));
  return new RegExp(`^${body.join('')}$`, 's');
}

/**
 * Whether the oracle tokens can be laid over the line's tokens.
 *
 * A literal consumes exactly one token; a token that carries a placeholder consumes
 * one or more, joined by the separators the line had. Depth-first with memoisation,
 * because the decision is a partition and greedy assignment of a wildcard is exactly
 * where a first-fit would claim a line is infeasible when a later cut would work.
 */
function alignable(
  lineTokens: readonly string[],
  oracleTokens: readonly string[],
  allowRuns: boolean,
): boolean {
  const seen = new Set<string>();
  const patternCache = new Map<number, RegExp>();

  const cut = (lineIndex: number, oracleIndex: number): boolean => {
    if (oracleIndex === oracleTokens.length) return lineIndex === lineTokens.length;
    if (lineIndex >= lineTokens.length) return false;

    const key = `${lineIndex}:${oracleIndex}`;
    if (seen.has(key)) return false;
    seen.add(key);

    const token = oracleTokens[oracleIndex]!;
    const pattern = patternCache.get(oracleIndex) ?? tokenPattern(token);
    patternCache.set(oracleIndex, pattern);

    if (WHOLE_PLACEHOLDER.test(token) || HAS_PLACEHOLDER.test(token)) {
      // A wildcard replaces one token; with `allowRuns` it may also collapse a run,
      // which is the collapse the annotations themselves use (`0 bytes sent,` → `<*>,`).
      const limit = allowRuns ? lineTokens.length : lineIndex + 1;
      for (let end = lineIndex + 1; end <= limit; end += 1) {
        if (!pattern.test(lineTokens.slice(lineIndex, end).join(' '))) continue;
        if (cut(end, oracleIndex + 1)) return true;
      }
      return false;
    }

    if (lineTokens[lineIndex] !== token) return false;
    return cut(lineIndex + 1, oracleIndex + 1);
  };

  return cut(0, 0);
}

/**
 * Whether a line-preserving parser could emit `oracle` for `line`.
 *
 * @returns `null` when it could, otherwise the reason it could not.
 */
export function boundOfLine(line: string, oracle: string, mode: CeilingMode = 'token'): LineBound {
  const lineTokens = tokensOf(line);
  const oracleTokens = tokensOf(oracle);
  if (alignable(lineTokens, oracleTokens, mode === 'run')) return null;
  return lineTokens.length === oracleTokens.length ? 'literal' : 'shape';
}

/**
 * The ceiling a corpus's annotation sets for a line-preserving parser.
 *
 * @param oracle - Oracle template per line, aligned with `lines`.
 * @param lines - Message bodies in the order they were scored.
 *
 * @throws when the two sequences are not the same length: an unaligned input would
 *   silently score line `i` against template `i+1`, which is the one mistake this
 *   module exists to make visible.
 */
export function computeTokenCeiling(
  oracle: readonly string[],
  lines: readonly string[],
  mode: CeilingMode = 'token',
): TokenCeiling {
  if (oracle.length !== lines.length) {
    throw new Error(
      `oracle and lines must be aligned: ${oracle.length} templates vs ${lines.length} lines`,
    );
  }

  const linesByTemplate = new Map<string, number[]>();
  let feasibleLines = 0;
  let shapeBoundLines = 0;
  let literalBoundLines = 0;
  const feasible = new Array<boolean>(lines.length);

  for (let index = 0; index < lines.length; index += 1) {
    const template = oracle[index]!;
    const group = linesByTemplate.get(template);
    if (group === undefined) linesByTemplate.set(template, [index]);
    else group.push(index);

    const bound = boundOfLine(lines[index]!, template, mode);
    feasible[index] = bound === null;
    if (bound === null) feasibleLines += 1;
    else if (bound === 'shape') shapeBoundLines += 1;
    else literalBoundLines += 1;
  }

  let feasibleTemplates = 0;
  for (const group of linesByTemplate.values()) {
    if (group.every((index) => feasible[index] === true)) feasibleTemplates += 1;
  }

  const total = lines.length;
  return {
    lines: total,
    feasibleLines,
    shapeBoundLines,
    literalBoundLines,
    lineCeiling: total === 0 ? 0 : feasibleLines / total,
    templates: linesByTemplate.size,
    feasibleTemplates,
    templateCeiling: linesByTemplate.size === 0 ? 0 : feasibleTemplates / linesByTemplate.size,
  };
}

/** One corpus of a ceiling report. */
export interface CeilingReportEntry {
  readonly dataset: string;
  /** Ceiling for a parser whose wildcard replaces exactly one token. */
  readonly token: TokenCeiling;
  /** Ceiling for a parser whose wildcard may also collapse a run. */
  readonly run: TokenCeiling;
  /** PA the system scored, for the headroom column. */
  readonly pa: number;
  /** FTA the system scored, for the headroom column. */
  readonly fta: number;
}

/** A ceiling report over several corpora. */
export interface CeilingReport {
  readonly system: string;
  readonly corpora: readonly CeilingReportEntry[];
  /** Macro means, because corpora differ in size by two orders of magnitude. */
  readonly macro: {
    readonly tokenCeiling: number;
    readonly runCeiling: number;
    readonly templateCeiling: number;
    readonly pa: number;
    readonly fta: number;
  };
}

/** Average a list, `0` when it is empty. */
function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Assemble the report, computing the macro means once. */
export function buildCeilingReport(
  system: string,
  corpora: readonly CeilingReportEntry[],
): CeilingReport {
  return {
    system,
    corpora,
    macro: {
      tokenCeiling: mean(corpora.map((entry) => entry.token.lineCeiling)),
      runCeiling: mean(corpora.map((entry) => entry.run.lineCeiling)),
      templateCeiling: mean(corpora.map((entry) => entry.token.templateCeiling)),
      pa: mean(corpora.map((entry) => entry.pa)),
      fta: mean(corpora.map((entry) => entry.fta)),
    },
  };
}

/** Percent with one decimal, the project's reporting precision. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Signed percentage points, the project's headroom unit. */
function points(value: number): string {
  return `${(value * 100).toFixed(1)}pp`;
}

/**
 * Render the report as Markdown.
 *
 * Two ceilings, because they name two different pieces of work. `token` is what a
 * parser that replaces exactly one token with one wildcard can reach; `run` is what
 * one that can also collapse a run can reach. The distance between the score and
 * `token` is token-level typing still owed; the distance between `token` and `run`
 * is a collapse mechanism the annotations use and this engine does not.
 */
export function renderCeilingMarkdown(report: CeilingReport): string {
  const lines: string[] = [];
  lines.push(`## Line-preserving ceiling — ${report.system}`);
  lines.push('');
  lines.push(
    'A line is *feasible* when the template can be laid over the line’s own tokens',
    'without inventing or dropping text: every literal kept, every wildcard covering',
    'text the line has. `Shape` counts the lines where no layout exists at all, so no',
    'line-preserving parser can score them. The two ceiling columns differ on whether a',
    'wildcard may collapse a run of tokens (`0 bytes sent,` → `<*>,`): `Token` is the',
    'stricter class, `Run` the class this engine actually belongs to, because a masking',
    'rule that spans whitespace already collapses. `Headroom` is measured against `Run`.',
  );
  lines.push('');
  lines.push(
    '| Dataset | Lines | Shape | PA | Token ceiling | Run ceiling | Headroom | FTA | Template ceiling |',
  );
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const entry of report.corpora) {
    lines.push(
      `| ${entry.dataset} | ${entry.token.lines} | ${entry.token.shapeBoundLines} | ${percent(entry.pa)} | ${percent(entry.token.lineCeiling)} | ${percent(entry.run.lineCeiling)} | ${points(entry.run.lineCeiling - entry.pa)} | ${percent(entry.fta)} | ${percent(entry.token.templateCeiling)} |`,
    );
  }
  lines.push(
    `| **Macro** | — | — | **${percent(report.macro.pa)}** | **${percent(report.macro.tokenCeiling)}** | **${percent(report.macro.runCeiling)}** | **${points(report.macro.runCeiling - report.macro.pa)}** | **${percent(report.macro.fta)}** | **${percent(report.macro.templateCeiling)}** |`,
  );
  lines.push('');
  lines.push(
    `Reading: the engine is ${points(report.macro.runCeiling - report.macro.pa)} below the ceiling its own class allows, and ${points(report.macro.runCeiling - report.macro.tokenCeiling)} of that distance is only reachable by collapsing runs — every other point is token-level typing it does not do yet. A corpus whose two ceilings coincide owes nothing to a collapse; one where they are far apart owes most of its distance to it.`,
  );
  lines.push('');
  return lines.join('\n');
}
