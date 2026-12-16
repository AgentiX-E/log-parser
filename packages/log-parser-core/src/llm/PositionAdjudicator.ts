/**
 * Position-level semantic adjudication.
 *
 * A template miner records what its evidence supports: a token every member spells
 * the same way stays literal, a token the masker recognised as a value becomes a
 * placeholder. Two positions are still ambiguous without semantic knowledge:
 *
 * - a literal word that names an entity (`root`, `fztu`) rather than event text;
 * - a placeholder whose members all spell one value (`<*>` over `view`) or whose
 *   spellings name separate events (`view` and `modify`).
 *
 * Asking a model to rewrite the whole template gives it too much freedom (measured:
 * +0.12pp inside the noise band). This contract keeps the answer a binary decision
 * per token index, batched across templates in one round-trip, so a provider has no
 * way to restructure a template and the caller can validate every index against the
 * template it sent.
 */

/** One template plus the member lines whose tokens sit at the same positions. */
export interface PositionAdjudicationRequest {
  /** Template whose whitespace-delimited tokens are being classified. */
  readonly template: string;
  /** Member lines the template covers, at most a few distinct examples. */
  readonly samples: readonly string[];
}

/** The variable token indexes of one template. */
export interface PositionAdjudicationResult {
  readonly variablePositions: readonly number[];
}

/** Token usage of one adjudication round-trip. */
export interface PositionAdjudicationUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/** Answers aligned with the request list. */
export interface PositionAdjudicationResponse {
  readonly results: readonly PositionAdjudicationResult[];
  readonly usage?: PositionAdjudicationUsage;
}

/**
 * Optional provider capability: classify the positions of several templates in one
 * round-trip.
 *
 * Providers are not required to implement it. The product does not require it to
 * parse logs; the benchmark uses it to measure whether semantics can price the
 * ambiguity deterministic evidence leaves behind.
 */
export interface IPositionAdjudicator {
  /** Model identifier used in cost reports. */
  readonly modelId: string;
  /** Classify the tokens of every request in one call. */
  adjudicatePositions(
    requests: readonly PositionAdjudicationRequest[],
  ): Promise<PositionAdjudicationResponse>;
}

/** Narrow a value to {@link IPositionAdjudicator} without instanceof checks. */
export function isPositionAdjudicator(value: unknown): value is IPositionAdjudicator {
  if (typeof value !== 'object' || value === null) return false;
  return (
    typeof (value as Partial<IPositionAdjudicator>).adjudicatePositions === 'function' &&
    typeof (value as Partial<IPositionAdjudicator>).modelId === 'string'
  );
}

/** System prompt shared by every provider implementation. */
export const POSITION_ADJUDICATION_SYSTEM_PROMPT = `You are a log-template position classifier.

For each template, decide for every token index whether the token is a variable value or constant event text.

Rules:
1. A token is variable when two records of the same event can carry a different value there, even if every example happens to show one value.
2. A token is constant when it is fixed words of the event message.
3. A literal word that names an entity (a user, host, service, file or address) is a variable, not event text.
4. A placeholder such as <*> can still be constant when every record spells the same fixed text there.
5. Classify whole tokens only; never invent placeholders inside a token.

Respond ONLY with JSON matching: {"results":[{"id":0,"variables":[1,3]}]}
"variables" lists only the zero-based variable indexes; an empty list means every token is constant.`;

/** Split a template the same way the metrics do. */
function templateTokens(template: string): string[] {
  const trimmed = template.trim();
  return trimmed.length === 0 ? [] : trimmed.split(/\s+/);
}

/**
 * Build one batched prompt for position adjudication.
 *
 * Indexes are enumerated beside each token so the answer can name a position
 * without re-tokenising prose, and every request carries an explicit id so a model
 * that reorders or drops entries is caught instead of silently misaligned.
 */
export function buildPositionAdjudicationPrompt(
  requests: readonly PositionAdjudicationRequest[],
): string {
  const sections = requests.map((request, index) => {
    const tokens = templateTokens(request.template)
      .map((token, position) => `[${position}] ${token}`)
      .join(' ');
    const examples =
      request.samples.length === 0
        ? '(no examples)'
        : request.samples.map((line, position) => `[${position + 1}] ${line}`).join('\n');
    return `### Request ${index}\ntokens: ${tokens}\nexamples:\n${examples}`;
  });

  return (
    `The input contains ${requests.length} request${requests.length === 1 ? '' : 's'}.\n` +
    'Respond with JSON: {"results":[{"id":0,"variables":[1,3]}]}\n' +
    'Every request id must appear exactly once.\n\n' +
    sections.join('\n\n')
  );
}

/**
 * Keep only valid indexes for a template of `tokenCount` tokens.
 *
 * A model answer is untrusted input: an out-of-range index, a duplicate or a
 * fractional number would address no token or address one twice. Refusing the
 * invalid entries keeps the caller's rewrite total rather than throwing away an
 * otherwise usable answer.
 */
export function normalizeVariablePositions(
  positions: readonly number[],
  tokenCount: number,
): number[] {
  const kept = new Set<number>();
  for (const position of positions) {
    if (!Number.isInteger(position)) continue;
    if (position < 0 || position >= tokenCount) continue;
    kept.add(position);
  }
  return [...kept].sort((left, right) => left - right);
}
