/**
 * Resolve LLM providers from the environment.
 *
 * DeepSeek is the default because it is the cheapest model that satisfies the
 * extraction contract; Zhipu is accepted as the second provider so that a run is
 * never blocked by a single vendor's quota (the failure mode we actually hit).
 * Shared by the single-run harness and the repeat protocol so a paid experiment
 * cannot accidentally be routed by two different rules.
 *
 * `resolveProvider` is the cheap extraction model. `resolveReflectionProvider`
 * is the optional strong repair model of LibreLog (ACM TOSEM 2026) RQ6: a
 * stronger, more expensive model spent only on groups that failed verification.
 * It is driven by a separate env var and returns null when unset, so every
 * existing run — and the shipped product default — stays bit-identical.
 */

import type { ILLMProvider } from '@agentix-e/log-parser-core';
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

/** Build one provider from a model id and the same key resolution both paths share. */
function buildProvider(
  model: string | undefined,
  env: NodeJS.ProcessEnv,
): { provider: ILLMProvider; label: string } | null {
  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  if (deepseekKey) {
    // Accept a prefixed id (`deepseek/deepseek-reasoner`) as an alias, the way every
    // labeller writes it; the vendor API rejects the prefix as an unknown model and the
    // provider failed every call without a single token recorded. The same spelling
    // reaches the label either way.
    const id = (model ?? 'deepseek-chat').replace(/^deepseek\//, '');
    return {
      provider: new OpenAICompatibleProvider({
        provider: 'deepseek',
        model: id,
        apiKey: deepseekKey,
      }),
      label: `deepseek/${id}`,
    };
  }

  const zhipuKey = env.ZHIPU_API_KEY?.trim();
  if (zhipuKey) {
    return {
      provider: new OpenAICompatibleProvider({
        provider: 'custom',
        model: model ?? 'glm-4-flash',
        apiKey: zhipuKey,
        baseURL: 'https://open.bigmodel.cn/api/paas/v4',
      }),
      label: `zhipu/${model ?? 'glm-4-flash'}`,
    };
  }

  return null;
}

export function resolveProvider(
  env: NodeJS.ProcessEnv = process.env,
): { provider: ILLMProvider; label: string } | null {
  // An unset repository variable arrives as an empty string, not as undefined.
  // Treating it as a value made the workflow fail with "model is required".
  const model = env.LOG_PARSER_BENCH_LLM_MODEL?.trim() || undefined;
  return buildProvider(model, env);
}

/**
 * The dedicated reflection (repair) provider, when a run asks for one.
 *
 * Returns null when `LOG_PARSER_BENCH_REFLECTION_MODEL` is unset or blank — the
 * case for every shipped and every historical run. In that case the pipeline
 * reuses the primary provider for repairs (the default, unchanged behaviour).
 * A requested model with no configured key is an error surfaced as null rather
 * than a silent downgrade to the cheap model: the caller fails the run instead
 * of publishing a hybrid number that never used the strong model.
 */
export function resolveReflectionProvider(
  env: NodeJS.ProcessEnv = process.env,
): { provider: ILLMProvider; label: string } | null {
  const model = env.LOG_PARSER_BENCH_REFLECTION_MODEL?.trim() || undefined;
  if (model === undefined) return null;
  return buildProvider(model, env);
}
