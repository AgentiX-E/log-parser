import { generateObject, generateText } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type {
  BatchExtractionOptions,
  CorpusConventionAuditResponse,
  IBatchLLMProvider,
  ICorpusConventionAuditor,
  IPositionAdjudicator,
  LlmBatchExtractionResult,
  LlmTemplateResult,
  PositionAdjudicationRequest,
  PositionAdjudicationResponse,
  PositionAdjudicationResult,
} from '@agentix-e/log-parser-core';
import {
  CONVENTION_AUDIT_SYSTEM_PROMPT,
  MAX_CONVENTION_SUSPECTS,
  POSITION_ADJUDICATION_SYSTEM_PROMPT,
  PromptBuilder,
  buildConventionAuditPrompt,
  buildPositionAdjudicationPrompt,
  normalizeSuspectIndices,
  normalizeVariablePositions,
} from '@agentix-e/log-parser-core';

/**
 * Supported provider types for OpenAI-compatible LLM backends.
 *
 * - `ollama`: Local models via Ollama (localhost:11434/v1).
 * - `openai`: OpenAI API (api.openai.com/v1).
 * - `deepseek`: DeepSeek API (api.deepseek.com/v1).
 * - `anthropic`: Anthropic API (requires compatible adapter).
 * - `custom`: Any OpenAI-compatible endpoint.
 */
export type LLMProviderType = 'ollama' | 'openai' | 'deepseek' | 'anthropic' | 'custom';

/**
 * Configuration for an OpenAI-compatible LLM provider.
 */
export interface OpenAICompatibleConfig {
  /** Provider type. */
  readonly provider: LLMProviderType;
  /** Model identifier (e.g., "qwen2.5:7b", "gpt-4o-mini"). */
  readonly model: string;
  /** API key. Not required for local providers (Ollama). */
  readonly apiKey?: string;
  /** Base URL for the API endpoint. Defaults are provider-specific. */
  readonly baseURL?: string;
  /**
   * Completion budget per call, in tokens.
   *
   * A reasoning model spends this budget on its reasoning before it writes anything
   * the caller can use, so the provider's own default can be exhausted by the
   * thinking and cut the answer mid-object. Setting it explicitly is the difference
   * between `finish_reason: "stop"` and a truncated template that has to be thrown
   * away and re-requested. Left undefined, the endpoint's default applies.
   */
  readonly maxOutputTokens?: number;
  /**
   * Timeout for one provider request, in milliseconds.
   *
   * A stalled socket is not a wrong answer, it is no answer: without a bound the
   * SDK waits forever and the pipeline never reaches the deterministic fallback it
   * already holds. One production run spent two hours and forty-eight minutes on a
   * single unreturned response before the job timed out. Defaults to two minutes;
   * a reasoning model or a large batch can be given more.
   */
  readonly requestTimeoutMs?: number;
}

/** Default per-request timeout: long enough for a reasoning answer, short enough to fail. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Default base URLs for known providers.
 */
const DEFAULT_BASE_URLS: Record<LLMProviderType, string> = {
  ollama: 'http://localhost:11434/v1',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  custom: 'http://localhost:11434/v1',
};

/**
 * Zod schema for structured LLM template extraction output.
 *
 * Uses NER-style annotation: the LLM identifies variable positions
 * and their categories rather than generating a free-form template string.
 */
const templateResultSchema = z.object({
  template: z.string().describe('The extracted log template with typed placeholders'),
  variables: z
    .array(
      z.object({
        position: z.number().describe('Zero-based position in the template token sequence'),
        value: z.string().describe('The original variable value from the log message'),
        category: z
          .enum(['IP', 'NUM', 'PATH', 'UUID', 'EMAIL', 'TIMESTAMP', 'HOSTNAME', 'GENERIC'])
          .describe('The detected variable category'),
      }),
    )
    .describe('NER-style variable annotations'),
  confidence: z.number().min(0).max(1).describe('Confidence score between 0 and 1'),
});

/**
 * Schema for a batched answer: one entry per group, keyed by explicit index.
 *
 * `index` is required rather than inferred from array position, so a model that
 * drops or reorders groups produces an alignment we can detect instead of a
 * silent shift that would attribute one group's template to another.
 */
const batchResultSchema = z.object({
  groups: z
    .array(
      z.object({
        index: z.number().int().min(0).describe('The group index this template belongs to'),
        template: z.string().describe('The extracted log template with typed placeholders'),
        variables: templateResultSchema.shape.variables.optional(),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .describe('One entry per input group'),
});

/**
 * Schema for position adjudication: one entry per request id, listing the
 * zero-based token indexes the model reads as variables.
 */
const positionResultSchema = z.object({
  results: z
    .array(
      z.object({
        id: z.number().int().min(0).describe('The request id this answer belongs to'),
        variables: z.array(z.number().int()).describe('Zero-based variable token indexes'),
      }),
    )
    .describe('One entry per input request'),
});

/** Schema for a corpus convention audit: indexes into the supplied template list. */
const conventionAuditSchema = z.object({
  indices: z.array(z.number().int()).describe('Suspicious template indexes'),
});

/**
 * OpenAI-compatible LLM provider.
 *
 * Implements {@link ILLMProvider} using the Vercel AI SDK with structured output
 * via `generateObject()`. Supports any OpenAI-compatible endpoint: Ollama, OpenAI,
 * DeepSeek, Anthropic, or custom providers.
 *
 * **No network calls occur at construction time** — the provider lazily creates
 * the underlying AI SDK client. Network activity only occurs when `extractTemplate()`
 * is called.
 *
 * @example Basic usage with Ollama
 * ```typescript
 * import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';
 *
 * const llm = new OpenAICompatibleProvider({
 *   provider: 'ollama',
 *   model: 'qwen2.5:7b',
 *   baseURL: 'http://localhost:11434/v1',
 * });
 * ```
 *
 * @example Usage with OpenAI
 * ```typescript
 * const llm = new OpenAICompatibleProvider({
 *   provider: 'openai',
 *   model: 'gpt-4o-mini',
 *   apiKey: process.env.OPENAI_API_KEY,
 * });
 * ```
 *
 * @example Inject into pipeline
 * ```typescript
 * import { LogParserPipeline } from '@agentix-e/log-parser-core';
 *
 * const pipeline = new LogParserPipeline({ llmProvider: llm });
 * ```
 */

/**
 * Normalise provider usage.
 *
 * The AI SDK renamed the usage fields in v5 (`promptTokens`/`completionTokens`
 * became `inputTokens`/`outputTokens`), and this package bounds `ai` with a peer
 * range rather than pinning it. Reading only the old names silently reported
 * zero tokens on every v5+ install, which made cost invisible in exactly the
 * reports that exist to compare cost.
 *
 * A provider that reports only a total gets the conventional prompt share, so a
 * total is never mistaken for output-only.
 */
function readUsage(usage: unknown): { promptTokens: number; completionTokens: number } | undefined {
  if (usage === null || typeof usage !== 'object') return undefined;

  const record = usage as Record<string, unknown>;
  const pick = (...keys: readonly string[]): number | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    }
    return undefined;
  };

  const promptTokens = pick('promptTokens', 'inputTokens');
  const completionTokens = pick('completionTokens', 'outputTokens');
  if (promptTokens !== undefined || completionTokens !== undefined) {
    return { promptTokens: promptTokens ?? 0, completionTokens: completionTokens ?? 0 };
  }

  const total = pick('totalTokens');
  if (total === undefined) {
    // An object was present but carried no usable number: report zero rather than
    // "unknown", which is what the previous contract promised.
    return { promptTokens: 0, completionTokens: 0 };
  }
  const prompt = Math.round(total * 0.75);
  return { promptTokens: prompt, completionTokens: total - prompt };
}

/**
 * The JSON object at `start`, or undefined when the text ends inside it.
 *
 * A regex cannot do this: `{"a":1} and {"b":2}` has two objects, `{"a":"}"}` contains
 * a brace inside a string, and a truncated answer has none. Scanning with a depth
 * counter that honours string escapes answers all three, and "undefined" is then a
 * meaningful result — it means the payload was never completed.
 */
function balancedObject(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return undefined;
}

/**
 * The first complete JSON object in a model's answer.
 *
 * Prefers a fenced block, because a model that explains itself puts the payload in
 * one; falls back to the first balanced object, because a model that does not fence
 * still usually leads with the answer. Trailing prose is ignored whether or not it
 * contains braces, which is what the previous first-brace-to-last-brace match got
 * wrong: `{"template":…} … if {you} need more` parsed as one malformed object and the
 * whole message became the template.
 */
function jsonPayload(text: string): string | undefined {
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    const body = match[1]!.trim();
    if (!body.startsWith('{')) continue;
    const fenced = balancedObject(body, 0);
    if (fenced !== undefined) return fenced;
  }
  const start = text.indexOf('{');
  return start === -1 ? undefined : balancedObject(text, start);
}

/** An answer as the provider returns it, before it is trusted. */
interface ParsedAnswer {
  readonly template: string;
  readonly variables: LlmTemplateResult['variables'];
  readonly confidence: number;
}

/**
 * Why an answer was refused.
 *
 * Refusal is a first-class outcome, not an error: the caller keeps its deterministic
 * template, and a run that refuses every answer costs its prompts and changes nothing,
 * which is a measurable, publishable result. The reason is kept because "the budget
 * ran out" and "the model answered without a template" call for different fixes.
 */
type Refusal = 'truncated' | 'incomplete' | 'empty';

type ReadOutcome = { readonly answer: ParsedAnswer } | { readonly refused: Refusal };

/**
 * Read a text answer, or refuse it.
 *
 * Four outcomes, deliberately distinguished:
 *
 * - **truncated** (`finishReason: 'length'`) → refused. The budget ran out inside the
 *   object, so whatever text exists is a JSON prefix rather than a template.
 * - **incomplete** — text that opens a bracket and never closes it, or a payload that
 *   does not parse. Returning it as a template would hand the pipeline a literal that
 *   was never a literal.
 * - **empty** — a well-formed envelope with no `template` field. The envelope is not
 *   the answer, and a raw JSON object as a template is nonsense the widening gate
 *   would have to reject one line later.
 * - **a complete object, or bare prose** → the answer. Prose keeps its long-standing
 *   0.7: some models answer with a bare template despite the instruction to use JSON,
 *   and that answer is usable.
 */
function readAnswer(text: string, finishReason: string | undefined): ReadOutcome {
  if (finishReason === 'length') return { refused: 'truncated' };

  const payload = jsonPayload(text);
  if (payload === undefined) {
    const trimmed = text.trim();
    if (trimmed === '') return { refused: 'empty' };
    if (trimmed.startsWith('{')) return { refused: 'incomplete' };
    return { answer: { template: trimmed, variables: [], confidence: 0.7 } };
  }

  let parsed: { template?: unknown; variables?: unknown; confidence?: unknown };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return { refused: 'incomplete' };
  }

  const template = typeof parsed.template === 'string' ? parsed.template : '';
  if (template.trim() === '') return { refused: 'empty' };

  return {
    answer: {
      template,
      variables: Array.isArray(parsed.variables)
        ? (parsed.variables as LlmTemplateResult['variables'])
        : [],
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.7,
    },
  };
}

/**
 * Whether a failed structured-output call says something about the endpoint rather
 * than about this particular exchange.
 *
 * A refusal is remembered: `deepseek-reasoner` answers 400 to `response_format` on
 * every call, and a model that accepts the schema but never honours it fails to parse
 * on every call, so retrying the structured path per batch pays the full prompt again
 * for a known outcome. A timeout or a 429 says nothing about the endpoint and is not
 * remembered, because downgrading the whole run on one rate limit would trade quality
 * for a coincidence.
 */
/**
 * Whether a failed call was abandoned by our own timeout.
 *
 * Such an error says nothing about the endpoint and must not be remembered as an
 * unsupported structured-output endpoint, nor trigger the text fallback: that would
 * simply wait the same timeout out a second time.
 */
function isAbortError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const record = error as { name?: unknown; message?: unknown; cause?: unknown };
  if (record.name === 'AbortError' || record.name === 'TimeoutError') return true;
  const message = typeof record.message === 'string' ? record.message : '';
  if (/timed out|aborted/i.test(message)) return true;
  return record.cause !== undefined && isAbortError(record.cause);
}

function isUnsupportedStructuredOutput(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const record = error as { name?: unknown; statusCode?: unknown; message?: unknown };
  if (record.name === 'AI_NoObjectGeneratedError') return true;
  const status = record.statusCode;
  if (typeof status === 'number' && [400, 404, 405, 415, 422, 501].includes(status)) return true;
  const message = typeof record.message === 'string' ? record.message : '';
  return /response_format|json_schema|structured output/i.test(message);
}

export class OpenAICompatibleProvider
  implements IBatchLLMProvider, IPositionAdjudicator, ICorpusConventionAuditor
{
  readonly modelId: string;
  /** Batching capability marker; see {@link IBatchLLMProvider}. */
  readonly supportsBatching = true as const;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly model: any;
  /** Passed to every call; see {@link OpenAICompatibleConfig.maxOutputTokens}. */
  private readonly maxOutputTokens: number | undefined;
  /** Bound on one request; see {@link OpenAICompatibleConfig.requestTimeoutMs}. */
  private readonly requestTimeoutMs: number;
  /**
   * Whether this endpoint has been seen to refuse structured output.
   *
   * `unknown` tries the schema first, which is the cheapest path on endpoints that
   * support it: one call instead of a failed call plus a text call.
   */
  private structuredOutput: 'unknown' | 'unsupported' = 'unknown';

  constructor(config: OpenAICompatibleConfig) {
    if (!config.model || config.model.trim() === '') {
      throw new Error('model is required and must not be empty');
    }
    if (!['ollama', 'openai', 'deepseek', 'anthropic', 'custom'].includes(config.provider)) {
      throw new Error(
        `invalid provider type: "${config.provider}". Supported: ollama, openai, deepseek, anthropic, custom`,
      );
    }

    if (config.maxOutputTokens !== undefined) {
      if (!Number.isInteger(config.maxOutputTokens) || config.maxOutputTokens <= 0) {
        throw new Error('maxOutputTokens must be a positive integer');
      }
    }

    if (
      config.requestTimeoutMs !== undefined &&
      (!Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs <= 0)
    ) {
      throw new Error('requestTimeoutMs must be a positive integer');
    }

    this.modelId = `${config.provider}/${config.model}`;
    this.maxOutputTokens = config.maxOutputTokens;
    this.requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    const baseURL = config.baseURL ?? DEFAULT_BASE_URLS[config.provider];
    const client = createOpenAICompatible({
      name: config.provider,
      apiKey: config.apiKey ?? 'ollama',
      baseURL,
    });
    this.model = client.chatModel(config.model);
  }

  /**
   * Extract a common log template from representative samples.
   *
   * Calls the configured LLM with NER-style prompting (via {@link PromptBuilder})
   * and parses the structured output using a Zod schema.
   *
   * @param logSamples - Representative log samples selected by DPP sampling.
   * @returns Extracted template with variable annotations and confidence.
   */
  /**
   * Run one provider call under the request timeout.
   *
   * The timer is cleared on every exit, so a fast answer does not leave a pending
   * handle behind and a timed-out one aborts the socket rather than leaking it.
   */
  private async bounded<T>(call: (abortSignal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`request timed out after ${this.requestTimeoutMs}ms`));
    }, this.requestTimeoutMs);
    try {
      return await call(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    if (logSamples.length === 0) {
      return { template: '', variables: [], confidence: 0 };
    }

    const prompt = PromptBuilder.build(logSamples);

    if (this.structuredOutput === 'unknown') {
      try {
        const result = await this.bounded((abortSignal) =>
          generateObject({
            model: this.model,
            schema: templateResultSchema,
            system: PromptBuilder.SYSTEM_PROMPT,
            prompt,
            temperature: 0,
            abortSignal,
            ...(this.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: this.maxOutputTokens }),
          }),
        );

        return {
          template: result.object.template,
          variables: result.object.variables,
          confidence: result.object.confidence,
          usage: readUsage(result.usage),
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        // The endpoint's answer about structured output is an answer worth keeping;
        // a rate limit or a dropped socket is not. Either way the text path below is
        // the fallback — resilience is not traded for the memory.
        if (isUnsupportedStructuredOutput(error)) this.structuredOutput = 'unsupported';
      }
    }

    const textResult = await this.bounded((abortSignal) =>
      generateText({
        model: this.model,
        system: PromptBuilder.SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
        prompt,
        temperature: 0,
        abortSignal,
        ...(this.maxOutputTokens === undefined ? {} : { maxOutputTokens: this.maxOutputTokens }),
      }),
    );

    const read = readAnswer(textResult.text, textResult.finishReason);
    if ('refused' in read) {
      return { template: '', variables: [], confidence: 0, usage: readUsage(textResult.usage) };
    }

    return { ...read.answer, usage: readUsage(textResult.usage) };
  }

  /**
   * Extract templates for several independent groups in one round-trip.
   *
   * Cost rationale: the system prompt, the rules and the JSON schema are paid once
   * instead of once per group. On a corpus with 150 clusters packed into batches of
   * eight, that is roughly an eight-fold reduction in prompt tokens for the same
   * number of templates.
   *
   * Failure policy: a group the model omitted is returned with an empty template and
   * zero confidence rather than filled in with a neighbour's answer or with a
   * heuristic. The caller keeps its deterministic template in that case, so a
   * partial answer degrades to no answer — never to a wrong answer.
   *
   * @param groups - One sample list per independent group.
   */
  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
    options?: BatchExtractionOptions,
  ): Promise<LlmBatchExtractionResult> {
    if (groups.length === 0) return { templates: [] };

    // The single-group shortcut skips the batch prompt, which is fine for extraction
    // and wrong for review: a review without `current` re-derives the template from
    // the same evidence that produced it.
    if (groups.length === 1 && options?.currentTemplates === undefined) {
      const single = await this.extractTemplate(groups[0]!);
      return { templates: [single], usage: single.usage };
    }

    const prompt = PromptBuilder.buildBatch(groups, options?.currentTemplates);
    const empty = (): LlmTemplateResult => ({ template: '', variables: [], confidence: 0 });

    if (this.structuredOutput === 'unknown') {
      try {
        const result = await this.bounded((abortSignal) =>
          generateObject({
            model: this.model,
            schema: batchResultSchema,
            system: PromptBuilder.SYSTEM_PROMPT,
            prompt,
            temperature: 0,
            abortSignal,
            ...(this.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: this.maxOutputTokens }),
          }),
        );

        return {
          templates: alignBatch(result.object.groups, groups.length),
          usage: readUsage(result.usage),
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        // Same memory as the single-group path: DeepSeek and several gateways do not
        // implement a structured-output endpoint, and paying for that refusal once per
        // batch is the difference between one prompt per batch and two.
        if (isUnsupportedStructuredOutput(error)) this.structuredOutput = 'unsupported';
      }
    }

    const textResult = await this.bounded((abortSignal) =>
      generateText({
        model: this.model,
        system: PromptBuilder.SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
        prompt,
        temperature: 0,
        abortSignal,
        ...(this.maxOutputTokens === undefined ? {} : { maxOutputTokens: this.maxOutputTokens }),
      }),
    );

    const usage = readUsage(textResult.usage);

    // A truncated batch is no batch: a prefix of one group's object would be aligned
    // to whichever index happened to appear before the budget ran out.
    if (textResult.finishReason === 'length') {
      return { templates: groups.map(empty), usage };
    }

    const payload = jsonPayload(textResult.text);
    if (payload === undefined) {
      return { templates: groups.map(empty), usage };
    }

    try {
      const parsed = JSON.parse(payload) as {
        groups?: Array<{
          index?: number;
          template?: string;
          variables?: unknown;
          confidence?: number;
        }>;
      };
      const entries = Array.isArray(parsed.groups) ? parsed.groups : [];
      return { templates: alignBatch(entries, groups.length), usage };
    } catch {
      return { templates: groups.map(empty), usage };
    }
  }

  /**
   * Classify the tokens of several templates in one round-trip.
   *
   * The answer is a list of variable token indexes per request id, never a rewritten
   * template, so a model cannot restructure the template it was asked about. An
   * invalid or out-of-range index is dropped by {@link normalizeVariablePositions};
   * a missing or duplicated request id keeps its empty answer rather than borrowing
   * a neighbour's classification.
   */
  async adjudicatePositions(
    requests: readonly PositionAdjudicationRequest[],
  ): Promise<PositionAdjudicationResponse> {
    if (requests.length === 0) return { results: [] };

    const tokenCounts = requests.map((request) => {
      const trimmed = request.template.trim();
      return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
    });
    const prompt = buildPositionAdjudicationPrompt(requests);
    const empty = (): PositionAdjudicationResult[] =>
      requests.map(() => ({ variablePositions: [] }));

    if (this.structuredOutput === 'unknown') {
      try {
        const result = await this.bounded((abortSignal) =>
          generateObject({
            model: this.model,
            schema: positionResultSchema,
            system: POSITION_ADJUDICATION_SYSTEM_PROMPT,
            prompt,
            temperature: 0,
            abortSignal,
            ...(this.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: this.maxOutputTokens }),
          }),
        );

        return {
          results: alignPositionResults(result.object.results, tokenCounts),
          usage: readUsage(result.usage),
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        if (isUnsupportedStructuredOutput(error)) this.structuredOutput = 'unsupported';
      }
    }

    const textResult = await this.bounded((abortSignal) =>
      generateText({
        model: this.model,
        system: POSITION_ADJUDICATION_SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
        prompt,
        temperature: 0,
        abortSignal,
        ...(this.maxOutputTokens === undefined ? {} : { maxOutputTokens: this.maxOutputTokens }),
      }),
    );

    const usage = readUsage(textResult.usage);
    if (textResult.finishReason === 'length') {
      return { results: empty(), usage };
    }

    const payload = jsonPayload(textResult.text);
    if (payload === undefined) {
      return { results: empty(), usage };
    }

    try {
      const parsed = JSON.parse(payload) as {
        results?: Array<{ id?: number; variables?: unknown }>;
      };
      const entries = Array.isArray(parsed.results) ? parsed.results : [];
      return { results: alignPositionResults(entries, tokenCounts), usage };
    } catch {
      return { results: empty(), usage };
    }
  }

  /**
   * Nominate corpus templates whose shape looks inconsistent with the corpus.
   *
   * One call sees the whole numbered template list, which is the signal the
   * per-template selectors lacked. Indexes are validated against the list and
   * capped at {@link MAX_CONVENTION_SUSPECTS}; malformed or truncated answers
   * nominate nothing rather than guessing.
   */
  async auditConventions(templates: readonly string[]): Promise<CorpusConventionAuditResponse> {
    if (templates.length === 0) return { suspectIndices: [] };

    const prompt = buildConventionAuditPrompt(templates);
    if (this.structuredOutput === 'unknown') {
      try {
        const result = await this.bounded((abortSignal) =>
          generateObject({
            model: this.model,
            schema: conventionAuditSchema,
            system: CONVENTION_AUDIT_SYSTEM_PROMPT,
            prompt,
            temperature: 0,
            abortSignal,
            ...(this.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: this.maxOutputTokens }),
          }),
        );
        return {
          suspectIndices: normalizeSuspectIndices(result.object.indices, templates.length).slice(
            0,
            MAX_CONVENTION_SUSPECTS,
          ),
          usage: readUsage(result.usage),
        };
      } catch (error) {
        if (isAbortError(error)) throw error;
        if (isUnsupportedStructuredOutput(error)) this.structuredOutput = 'unsupported';
      }
    }

    const textResult = await this.bounded((abortSignal) =>
      generateText({
        model: this.model,
        system: CONVENTION_AUDIT_SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
        prompt,
        temperature: 0,
        abortSignal,
        ...(this.maxOutputTokens === undefined ? {} : { maxOutputTokens: this.maxOutputTokens }),
      }),
    );
    const usage = readUsage(textResult.usage);
    if (textResult.finishReason === 'length') return { suspectIndices: [], usage };
    const payload = jsonPayload(textResult.text);
    if (payload === undefined) return { suspectIndices: [], usage };
    try {
      const parsed = JSON.parse(payload) as { indices?: unknown };
      const raw = Array.isArray(parsed.indices) ? (parsed.indices as number[]) : [];
      return {
        suspectIndices: normalizeSuspectIndices(raw, templates.length).slice(
          0,
          MAX_CONVENTION_SUSPECTS,
        ),
        usage,
      };
    } catch {
      return { suspectIndices: [], usage };
    }
  }
}

/**
 * Place position answers onto their requests by declared id.
 *
 * Out-of-range ids, duplicate ids and non-integer indexes are dropped, and an
 * unanswered request keeps an empty list (every token constant) rather than the
 * previous request's answer.
 */
function alignPositionResults(
  entries: readonly { readonly id?: number; readonly variables?: unknown }[],
  tokenCounts: readonly number[],
): PositionAdjudicationResult[] {
  const results: PositionAdjudicationResult[] = tokenCounts.map(() => ({ variablePositions: [] }));
  const filled = new Set<number>();

  for (const entry of entries) {
    const id = entry.id;
    if (typeof id !== 'number' || !Number.isInteger(id)) continue;
    if (id < 0 || id >= tokenCounts.length || filled.has(id)) continue;
    filled.add(id);
    const raw = Array.isArray(entry.variables) ? (entry.variables as number[]) : [];
    results[id] = { variablePositions: normalizeVariablePositions(raw, tokenCounts[id]!) };
  }

  return results;
}

/**
 * Place model answers onto their groups by declared index.
 *
 * Invalid indexes are dropped, duplicates keep the first occurrence, and groups the
 * model never answered stay empty. Every one of those cases is a real model
 * behaviour, and each has a defined outcome instead of a silent misalignment.
 */
function alignBatch(
  entries: readonly {
    readonly index?: number | undefined;
    readonly template?: string | undefined;
    readonly variables?: unknown;
    readonly confidence?: number | undefined;
  }[],
  count: number,
): LlmTemplateResult[] {
  const templates: LlmTemplateResult[] = Array.from({ length: count }, () => ({
    template: '',
    variables: [],
    confidence: 0,
  }));
  const filled = new Set<number>();

  for (const entry of entries) {
    const index = entry.index;
    if (typeof index !== 'number' || !Number.isInteger(index)) continue;
    if (index < 0 || index >= count || filled.has(index)) continue;

    filled.add(index);
    templates[index] = {
      template: typeof entry.template === 'string' ? entry.template : '',
      variables: Array.isArray(entry.variables)
        ? (entry.variables as LlmTemplateResult['variables'])
        : [],
      confidence: typeof entry.confidence === 'number' ? entry.confidence : 0,
    };
  }

  return templates;
}
