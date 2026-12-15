import { describe, expect, it } from 'vitest';

import { resolveProvider } from './provider.js';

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
