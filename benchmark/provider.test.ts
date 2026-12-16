import { describe, expect, it } from 'vitest';

import { resolveProvider, resolveReflectionProvider } from './provider.js';

describe('resolveProvider', () => {
  it('prefers DeepSeek when its key is present', () => {
    const resolved = resolveProvider({
      DEEPSEEK_API_KEY: ' sk-test ',
      ZHIPU_API_KEY: 'zhipu-key',
    });
    expect(resolved?.label).toBe('deepseek/deepseek-chat');
  });

  it('takes the model override and ignores an empty one', () => {
    expect(
      resolveProvider({ DEEPSEEK_API_KEY: 'k', LOG_PARSER_BENCH_LLM_MODEL: 'deepseek-reasoner' })
        ?.label,
    ).toBe('deepseek/deepseek-reasoner');
    expect(
      resolveProvider({ DEEPSEEK_API_KEY: 'k', LOG_PARSER_BENCH_LLM_MODEL: '   ' })?.label,
    ).toBe('deepseek/deepseek-chat');
  });

  it('strips a vendor prefix from the model id so a dispatch cannot double it', () => {
    // A dispatch passing `deepseek/deepseek-reasoner` reached the API as
    // `deepseek/deepseek/deepseek-reasoner`, every call failed, and the hybrid row
    // read 0 tokens and the engine's score. The id is normalised and the label keeps
    // one vendor prefix.
    expect(
      resolveProvider({
        DEEPSEEK_API_KEY: 'k',
        LOG_PARSER_BENCH_LLM_MODEL: 'deepseek/deepseek-reasoner',
      })?.label,
    ).toBe('deepseek/deepseek-reasoner');
  });

  it('falls back to Zhipu when DeepSeek is absent or blank', () => {
    const resolved = resolveProvider({ DEEPSEEK_API_KEY: '  ', ZHIPU_API_KEY: 'z-key' });
    expect(resolved?.label).toBe('zhipu/glm-4-flash');
  });

  it('returns null when no key is configured', () => {
    expect(resolveProvider({})).toBeNull();
  });
});

describe('resolveReflectionProvider', () => {
  it('returns null when no reflection model is configured', () => {
    // Omitted = the primary provider is reused for repairs, preserving the
    // shipped, bit-identical behaviour (LibreLog RQ6 stays opt-in).
    expect(resolveReflectionProvider({ DEEPSEEK_API_KEY: 'k' })).toBeNull();
    expect(
      resolveReflectionProvider({ DEEPSEEK_API_KEY: 'k', LOG_PARSER_BENCH_REFLECTION_MODEL: '  ' }),
    ).toBeNull();
  });

  it('builds a distinct provider at the requested reflection model', () => {
    const primary = resolveProvider({
      DEEPSEEK_API_KEY: 'k',
      LOG_PARSER_BENCH_LLM_MODEL: 'deepseek-chat',
    });
    const reflection = resolveReflectionProvider({
      DEEPSEEK_API_KEY: 'k',
      LOG_PARSER_BENCH_LLM_MODEL: 'deepseek-chat',
      LOG_PARSER_BENCH_REFLECTION_MODEL: 'deepseek-reasoner',
    });
    expect(primary).not.toBeNull();
    expect(reflection).not.toBeNull();
    expect(reflection?.label).toBe('deepseek/deepseek-reasoner');
    // Two distinct provider objects: the strong model must not be the primary.
    // modelId is vendor-prefixed, which is the exact key the price table uses,
    // so ledger attribution prices the reflection tokens at the strong rate.
    expect(reflection?.provider).not.toBe(primary?.provider);
    expect(reflection?.provider.modelId).toBe('deepseek/deepseek-reasoner');
    expect(primary?.provider.modelId).toBe('deepseek/deepseek-chat');
  });

  it('strips a vendor prefix from the reflection model id', () => {
    const reflection = resolveReflectionProvider({
      DEEPSEEK_API_KEY: 'k',
      LOG_PARSER_BENCH_REFLECTION_MODEL: 'deepseek/deepseek-reasoner',
    });
    expect(reflection?.label).toBe('deepseek/deepseek-reasoner');
    expect(reflection?.provider.modelId).toBe('deepseek/deepseek-reasoner');
  });

  it('uses the reflection model on the Zhipu fallback too', () => {
    const reflection = resolveReflectionProvider({
      ZHIPU_API_KEY: 'z',
      LOG_PARSER_BENCH_REFLECTION_MODEL: 'glm-4-plus',
    });
    expect(reflection?.label).toBe('zhipu/glm-4-plus');
    expect(reflection?.provider.modelId).toBe('custom/glm-4-plus');
  });

  it('returns null when a reflection model is requested but no key exists', () => {
    expect(
      resolveReflectionProvider({ LOG_PARSER_BENCH_REFLECTION_MODEL: 'deepseek-reasoner' }),
    ).toBeNull();
  });
});
