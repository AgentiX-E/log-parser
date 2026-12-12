/**
 * LLM Provider abstraction.
 *
 * Design principle: core defines the interface contract ONLY.
 * Implementations live in application-layer packages (log-parser-llm, log-parser-webllm)
 * or user-provided custom implementations.
 *
 * Consumers:
 *   1. `npm install @agentix-e/log-parser-llm` → convenient OpenAI-compatible impl
 *   2. `npm install @agentix-e/log-parser-webllm` → browser WebLLM impl
 *   3. Implement this interface yourself → inject into Pipeline
 *   4. Don't inject → Pipeline degrades to pure drain-ts mode (zero LLM)
 *
 * Reference pattern: @agentix-e/nl2spel IVendorProvider
 */

/** Variable category types recognized in log messages. */
export type VariableCategory =
  'IP' | 'NUM' | 'PATH' | 'UUID' | 'EMAIL' | 'TIMESTAMP' | 'HOSTNAME' | 'GENERIC';

/** A single variable annotation extracted by the LLM. */
export interface VariableAnnotation {
  /** Zero-based position index in the template token sequence. */
  readonly position: number;
  /** The original variable value from the log message. */
  readonly value: string;
  /** The detected variable category. */
  readonly category: VariableCategory;
}

/** Result of an LLM template extraction call. */
export interface LlmTemplateResult {
  /** Extracted template string, e.g. "User <*> logged in from <IP>". */
  readonly template: string;
  /** NER-style variable annotations. */
  readonly variables: readonly VariableAnnotation[];
  /** Confidence score [0, 1]. */
  readonly confidence: number;
  /** Token consumption statistics for cost tracking. */
  readonly usage?: {
    readonly promptTokens: number;
    readonly completionTokens: number;
  };
}

/**
 * LLM Provider interface.
 *
 * Implementations extract common log templates from a set of sample log messages
 * using NER-style prompting (identify variables, don't "generate" templates).
 */
export interface ILLMProvider {
  /** Unique model identifier used in logs and metrics. */
  readonly modelId: string;

  /**
   * Extract a common template from representative log samples.
   *
   * Uses NER-style prompting: annotate variable positions and types
   * rather than generating a template string from scratch.
   *
   * @param logSamples - Representative log samples (pre-selected by DPP sampling).
   * @returns Extracted template, variable annotations, and confidence.
   */
  extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult>;
}

/** Result of a multi-group batch extraction. */
export interface LlmBatchExtractionResult {
  /** One entry per input group, in the same order. */
  readonly templates: readonly LlmTemplateResult[];
  /** Token usage of the single round-trip that produced all templates. */
  readonly usage?: {
    readonly promptTokens: number;
    readonly completionTokens: number;
  };
}

/**
 * Optional provider capability: extract templates for several *independent*
 * groups in one round-trip.
 *
 * Batching across groups is the largest single cost lever available to a
 * parser: it amortises the system prompt, the instructions and the JSON schema
 * over N groups instead of paying for them N times. LogBatcher's central claim
 * is exactly this (one call per partition, demonstration-free).
 *
 * Providers are not required to implement it — {@link LogParserPipeline} falls
 * back to per-group calls when the capability is absent, so a custom provider
 * written against `ILLMProvider` alone keeps working.
 */
/** Optional context for a batched extraction. */
export interface BatchExtractionOptions {
  /**
   * The template already in force for each group, aligned by index.
   *
   * Supplying it turns extraction into *adjudication*: the model is asked which of
   * the current literals are really variables instead of deriving a template from
   * scratch. That is both cheaper (the answer is mostly a copy edit) and safer (a
   * model editing one position cannot silently restructure a whole template), which
   * is what makes reviewing hundreds of converged clusters affordable.
   */
  readonly currentTemplates?: readonly string[];
}

export interface IBatchLLMProvider extends ILLMProvider {
  /** Marker so callers can narrow without instanceof checks across packages. */
  readonly supportsBatching: true;
  extractTemplateBatches(
    groups: readonly (readonly string[])[],
    options?: BatchExtractionOptions,
  ): Promise<LlmBatchExtractionResult>;
}

/** Narrow an {@link ILLMProvider} to the batch capability when present. */
export function supportsBatching(provider: ILLMProvider): provider is IBatchLLMProvider {
  return (
    (provider as Partial<IBatchLLMProvider>).supportsBatching === true &&
    typeof (provider as Partial<IBatchLLMProvider>).extractTemplateBatches === 'function'
  );
}
