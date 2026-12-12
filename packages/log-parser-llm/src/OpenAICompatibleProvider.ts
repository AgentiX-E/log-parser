import { generateObject, generateText } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type {
  BatchExtractionOptions,
  IBatchLLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '@agentix-e/log-parser-core';
import { PromptBuilder } from '@agentix-e/log-parser-core';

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
}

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

export class OpenAICompatibleProvider implements IBatchLLMProvider {
  readonly modelId: string;
  /** Batching capability marker; see {@link IBatchLLMProvider}. */
  readonly supportsBatching = true as const;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly model: any;

  constructor(config: OpenAICompatibleConfig) {
    if (!config.model || config.model.trim() === '') {
      throw new Error('model is required and must not be empty');
    }
    if (!['ollama', 'openai', 'deepseek', 'anthropic', 'custom'].includes(config.provider)) {
      throw new Error(
        `invalid provider type: "${config.provider}". Supported: ollama, openai, deepseek, anthropic, custom`,
      );
    }

    this.modelId = `${config.provider}/${config.model}`;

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
  async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    if (logSamples.length === 0) {
      return { template: '', variables: [], confidence: 0 };
    }

    const prompt = PromptBuilder.build(logSamples);

    // Try structured output first (supported by OpenAI, etc.)
    try {
      const result = await generateObject({
        model: this.model,
        schema: templateResultSchema,
        system: PromptBuilder.SYSTEM_PROMPT,
        prompt,
        temperature: 0,
      });

      return {
        template: result.object.template,
        variables: result.object.variables,
        confidence: result.object.confidence,
        usage: readUsage(result.usage),
      };
    } catch {
      // Fallback: use generateText + manual JSON parsing
      // (needed for providers like DeepSeek that don't support structured outputs)
    }

    const textResult = await generateText({
      model: this.model,
      system: PromptBuilder.SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
      prompt,
      temperature: 0,
    });

    const jsonMatch = textResult.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { template: textResult.text.trim(), variables: [], confidence: 0.7 };
    }

    try {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        template: parsed.template ?? textResult.text.trim(),
        variables: Array.isArray(parsed.variables) ? parsed.variables : [],
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.7,
        usage: readUsage(textResult.usage),
      };
    } catch {
      return { template: textResult.text.trim(), variables: [], confidence: 0.5 };
    }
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

    try {
      const result = await generateObject({
        model: this.model,
        schema: batchResultSchema,
        system: PromptBuilder.SYSTEM_PROMPT,
        prompt,
        temperature: 0,
      });

      return {
        templates: alignBatch(result.object.groups, groups.length),
        usage: readUsage(result.usage),
      };
    } catch {
      // Fall through to unstructured output: DeepSeek and several gateways do not
      // implement a structured-output endpoint.
    }

    const textResult = await generateText({
      model: this.model,
      system: PromptBuilder.SYSTEM_PROMPT + '\nRespond ONLY with a valid JSON object.',
      prompt,
      temperature: 0,
    });

    const jsonMatch = textResult.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { templates: groups.map(empty), usage: readUsage(textResult.usage) };
    }

    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        groups?: Array<{
          index?: number;
          template?: string;
          variables?: unknown;
          confidence?: number;
        }>;
      };
      const entries = Array.isArray(parsed.groups) ? parsed.groups : [];
      return { templates: alignBatch(entries, groups.length), usage: readUsage(textResult.usage) };
    } catch {
      return { templates: groups.map(empty), usage: readUsage(textResult.usage) };
    }
  }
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
