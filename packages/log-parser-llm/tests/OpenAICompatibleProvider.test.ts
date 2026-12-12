import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OpenAICompatibleProvider } from '../src/OpenAICompatibleProvider.js';

vi.mock('ai', () => ({
  generateObject: vi.fn().mockResolvedValue({
    object: { template: 'ok', variables: [], confidence: 0.95 },
    usage: { promptTokens: 50, completionTokens: 20 },
    finishReason: 'stop',
    warnings: undefined,
    rawResponse: { headers: {} },
    toJsonResponse: vi.fn(),
    response: {} as Response,
  }),
  generateText: vi.fn().mockResolvedValue({
    text: '{"template":"ok","variables":[],"confidence":0.9}',
    usage: { promptTokens: 30, completionTokens: 15 },
    finishReason: 'stop',
    warnings: undefined,
    rawResponse: { headers: {} },
    response: {} as Response,
  }),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn(() => ({
    chatModel: vi.fn((modelId: string) => ({
      specificationVersion: 'v1',
      provider: 'mock',
      modelId,
    })),
  })),
}));

import { generateObject, generateText } from 'ai';
const gObj = vi.mocked(generateObject);
const gTxt = vi.mocked(generateText);

function mockObj(overrides: Record<string, unknown> = {}) {
  return {
    object: { template: 't', variables: [], confidence: 1 },
    usage: { promptTokens: 10, completionTokens: 5 },
    finishReason: 'stop',
    warnings: undefined,
    rawResponse: { headers: {} },
    toJsonResponse: vi.fn(),
    response: {} as Response,
    ...overrides,
  };
}

describe('OpenAICompatibleProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gObj.mockResolvedValue(mockObj() as never);
    gTxt.mockResolvedValue({
      text: '{"template":"ok","variables":[],"confidence":0.9}',
      usage: { promptTokens: 30, completionTokens: 15 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
  });

  it('ollama modelId', () => {
    expect(new OpenAICompatibleProvider({ provider: 'ollama', model: 'qwen2.5:7b' }).modelId).toBe(
      'ollama/qwen2.5:7b',
    );
  });
  it('openai modelId', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk' }).modelId,
    ).toBe('openai/gpt-4o');
  });
  it('deepseek modelId', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'deepseek', model: 'dc', apiKey: 'sk' }).modelId,
    ).toBe('deepseek/dc');
  });
  it('anthropic modelId', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'anthropic', model: 'c3h', apiKey: 'sk' }).modelId,
    ).toBe('anthropic/c3h');
  });
  it('custom baseURL', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'custom', model: 'm', baseURL: 'https://x.com/v1' })
        .modelId,
    ).toBe('custom/m');
  });
  it('throws on invalid provider', () => {
    expect(() => new OpenAICompatibleProvider({ provider: 'bad' as never, model: 't' })).toThrow(
      /invalid provider type/,
    );
  });
  it('throws on empty model', () => {
    expect(() => new OpenAICompatibleProvider({ provider: 'ollama', model: '' })).toThrow(
      /model is required/,
    );
  });
  it('special chars in model', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'ollama', model: 'qw:7b-q4_K_M' }).modelId,
    ).toBe('ollama/qw:7b-q4_K_M');
  });

  // Happy path
  it('extracts template via structured output', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          template: 'User <*> logged in from <IP>',
          variables: [{ position: 1, value: 'a', category: 'GENERIC' }],
          confidence: 0.95,
        },
        usage: { promptTokens: 100, completionTokens: 30 },
      }) as never,
    );
    const p = new OpenAICompatibleProvider({ provider: 'ollama', model: 'q' });
    const r = await p.extractTemplate(['log1', 'log2']);
    expect(r.template).toBe('User <*> logged in from <IP>');
    expect(r.confidence).toBe(0.95);
    expect(r.usage).toEqual({ promptTokens: 100, completionTokens: 30 });
  });

  it('empty samples returns zeros', async () => {
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate([]);
    expect(r.template).toBe('');
    expect(r.confidence).toBe(0);
  });

  it('usage undefined when not provided', async () => {
    gObj.mockResolvedValueOnce(mockObj({ usage: undefined }) as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.usage).toBeUndefined();
  });

  // Fallback path
  it('falls back to generateText on error', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"T","variables":[],"confidence":0.9}',
      usage: { promptTokens: 10, completionTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.template).toBe('T');
    expect(r.confidence).toBe(0.9);
  });

  it('fallback with no JSON returns raw text', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: 'raw template output',
      usage: undefined,
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.template).toBe('raw template output');
    expect(r.confidence).toBe(0.7);
  });

  it('fallback double failure returns 0.5 confidence', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{not valid: json}',
      usage: undefined,
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.template).toBe('{not valid: json}');
    expect(r.confidence).toBe(0.5);
  });

  it('fallback partial JSON', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"only"}',
      usage: undefined,
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.template).toBe('only');
    expect(r.confidence).toBe(0.7);
  });

  it('fallback with non-array variables', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"t","variables":"x","confidence":0.8}',
      usage: undefined,
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.variables).toEqual([]);
  });

  // All provider types
  it('ollama default baseURL branch', () => {
    expect(new OpenAICompatibleProvider({ provider: 'ollama', model: 'llama3' }).modelId).toBe(
      'ollama/llama3',
    );
  });
  it('openai default baseURL branch', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'openai', model: 'gpt-4', apiKey: 'sk' }).modelId,
    ).toBe('openai/gpt-4');
  });
  it('deepseek default baseURL branch', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'deepseek', model: 'dc', apiKey: 'sk' }).modelId,
    ).toBe('deepseek/dc');
  });
  it('anthropic default baseURL branch', () => {
    expect(
      new OpenAICompatibleProvider({ provider: 'anthropic', model: 'c3h', apiKey: 'sk-ant' })
        .modelId,
    ).toBe('anthropic/c3h');
  });
  it('custom default baseURL branch', () => {
    expect(new OpenAICompatibleProvider({ provider: 'custom', model: 'm' }).modelId).toBe(
      'custom/m',
    );
  });

  // ── Branch coverage edge cases ──

  it('happy path: usage has promptTokens but not completionTokens', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: { template: 't', variables: [], confidence: 1 },
        usage: { promptTokens: 10 },
      }) as never,
    );
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 0 });
  });

  it('fallback: JSON missing template field uses raw text', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"confidence":0.8,"variables":[]}',
      usage: undefined,
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.template).toBe('{"confidence":0.8,"variables":[]}');
  });

  it('fallback: usage has no promptTokens defaults to 0', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"t","variables":[],"confidence":0.8}',
      usage: { completionTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.usage).toEqual({ promptTokens: 0, completionTokens: 5 });
  });

  it('happy path: usage empty object defaults both tokens to 0', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ object: { template: 't', variables: [], confidence: 1 }, usage: {} }) as never,
    );
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });

  it('fallback: usage empty object defaults both tokens to 0', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"t","variables":[],"confidence":0.8}',
      usage: {},
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const r = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).extractTemplate(['l']);
    expect(r.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });
});

/**
 * Usage normalisation.
 *
 * The AI SDK renamed the usage fields in v5. Reading only the v4 names reported
 * zero tokens on every v5+ install, so benchmark cost silently read as $0 — the
 * one number the cost comparison depends on.
 */
describe('OpenAICompatibleProvider usage normalisation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the v5 input/output shape', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ usage: { inputTokens: 120, outputTokens: 40, totalTokens: 160 } }) as never,
    );
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'm', apiKey: 'k' });

    const result = await provider.extractTemplate(['a b']);

    expect(result.usage).toStrictEqual({ promptTokens: 120, completionTokens: 40 });
  });

  it('reads the v4 prompt/completion shape', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ usage: { promptTokens: 10, completionTokens: 5 } }) as never,
    );
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'm', apiKey: 'k' });

    const result = await provider.extractTemplate(['a b']);

    expect(result.usage).toStrictEqual({ promptTokens: 10, completionTokens: 5 });
  });

  it('splits a total-only report rather than reporting output-only', async () => {
    gObj.mockResolvedValueOnce(mockObj({ usage: { totalTokens: 200 } }) as never);
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'm', apiKey: 'k' });

    const result = await provider.extractTemplate(['a b']);

    expect(result.usage).toStrictEqual({ promptTokens: 150, completionTokens: 50 });
  });

  it('returns undefined when the provider reports no usage', async () => {
    gObj.mockResolvedValueOnce(mockObj({ usage: undefined }) as never);
    const provider = new OpenAICompatibleProvider({ provider: 'openai', model: 'm', apiKey: 'k' });

    const result = await provider.extractTemplate(['a b']);

    expect(result.usage).toBeUndefined();
  });

  it('reads usage on the text fallback path too', async () => {
    gObj.mockRejectedValueOnce(new Error('structured output unsupported'));
    gTxt.mockResolvedValueOnce({
      text: '{"template":"x","variables":[],"confidence":0.6}',
      usage: { inputTokens: 70, outputTokens: 10 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'm',
      apiKey: 'k',
    });

    const result = await provider.extractTemplate(['a b']);

    expect(result.template).toBe('x');
    expect(result.usage).toStrictEqual({ promptTokens: 70, completionTokens: 10 });
  });
});

/**
 * Batched extraction.
 *
 * Batching amortises the system prompt over N groups, which is the largest single
 * token lever in the pipeline. The tests below pin the alignment contract, because a
 * misaligned batch would attach one group's template to another group's logs and
 * score as a silent accuracy loss rather than an error.
 */
describe('OpenAICompatibleProvider batching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const provider = () =>
    new OpenAICompatibleProvider({ provider: 'deepseek', model: 'chat', apiKey: 'k' });

  it('declares the capability', () => {
    expect(provider().supportsBatching).toBe(true);
  });

  it('returns nothing for zero groups without calling a model', async () => {
    const result = await provider().extractTemplateBatches([]);

    expect(result.templates).toStrictEqual([]);
    expect(gObj).not.toHaveBeenCalled();
  });

  it('delegates a single group to the single-group path', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ object: { template: 'solo', variables: [], confidence: 1 } }) as never,
    );

    const result = await provider().extractTemplateBatches([['a 1', 'a 2']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['solo']);
    expect(gObj).toHaveBeenCalledTimes(1);
  });

  it('aligns answers by declared index, not by array position', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          groups: [
            { index: 2, template: 'third', confidence: 0.9 },
            { index: 0, template: 'first', confidence: 0.8 },
            { index: 1, template: 'second', confidence: 0.7 },
          ],
        },
        usage: { inputTokens: 100, outputTokens: 30 },
      }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1'], ['g2']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual([
      'first',
      'second',
      'third',
    ]);
    expect(result.usage).toStrictEqual({ promptTokens: 100, completionTokens: 30 });
  });

  it('leaves an omitted group empty instead of borrowing a neighbour', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ object: { groups: [{ index: 0, template: 'only', confidence: 1 }] } }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates[0]!.template).toBe('only');
    expect(result.templates[1]).toStrictEqual({ template: '', variables: [], confidence: 0 });
  });

  it('drops out-of-range, duplicate and non-integer indexes', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          groups: [
            { index: 0, template: 'kept', confidence: 1 },
            { index: 0, template: 'duplicate', confidence: 1 },
            { index: 9, template: 'out-of-range', confidence: 1 },
            { index: -1, template: 'negative', confidence: 1 },
            { index: 1.5, template: 'fractional', confidence: 1 },
            { template: 'no-index', confidence: 1 },
          ],
        },
      }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['kept', '']);
  });

  it('defaults a missing confidence to zero', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          groups: [
            { index: 0, template: 't' },
            { index: 1, template: 'u', confidence: 0.4 },
          ],
        },
      }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.confidence)).toStrictEqual([0, 0.4]);
  });

  it('parses a fenced JSON answer on the text fallback path', async () => {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({
      text:
        '```json\n{"groups":[{"index":0,"template":"A","confidence":0.5},' +
        '{"index":1,"template":"B","confidence":0.6}]}\n```',
      usage: { inputTokens: 90, outputTokens: 20 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['A', 'B']);
    expect(result.usage).toStrictEqual({ promptTokens: 90, completionTokens: 20 });
  });

  it('returns empty templates when the fallback answer has no JSON', async () => {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({
      text: 'I cannot help with that.',
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.confidence)).toStrictEqual([0, 0]);
  });

  it('returns empty templates when the fallback JSON is malformed', async () => {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({
      text: '{"groups":[{"index":0,"template":',
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['', '']);
  });

  it('returns empty templates when the fallback answer is unparseable JSON', async () => {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({
      text: '{"groups":[}',
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['', '']);
  });

  it('treats a non-string template and non-array variables as absent', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: { groups: [{ index: 0 }, { index: 1, template: 42, variables: 'x' }] },
      }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['', '']);
    expect(result.templates[1]!.variables).toStrictEqual([]);
  });

  it('treats a non-array groups field as no answer', async () => {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({
      text: '{"groups":"unexpected"}',
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: 'stop',
      warnings: undefined,
      rawResponse: { headers: {} },
      response: {} as Response,
    } as never);

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates.map((entry) => entry.confidence)).toStrictEqual([0, 0]);
  });

  it('passes variable annotations through when present', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          groups: [
            {
              index: 0,
              template: 'user <*>',
              confidence: 1,
              variables: [{ position: 1, value: 'root', category: 'GENERIC' }],
            },
          ],
        },
      }) as never,
    );

    const result = await provider().extractTemplateBatches([['g0'], ['g1']]);

    expect(result.templates[0]!.variables).toStrictEqual([
      { position: 1, value: 'root', category: 'GENERIC' },
    ]);
  });
});

/**
 * Review hints.
 *
 * A single group normally takes the cheap extraction shortcut, but that shortcut has
 * no way to carry `current`, and a review answered without it re-derives the template
 * from the same samples. The hint therefore has to force the batch prompt even for one
 * group.
 */
describe('OpenAICompatibleProvider review hints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the batch prompt for a single group that carries a hint', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: { groups: [{ index: 0, template: 'a <*>', confidence: 0.9 }] },
        usage: { inputTokens: 80, outputTokens: 8 },
      }) as never,
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'm',
      apiKey: 'k',
    });

    const result = await provider.extractTemplateBatches([['a 1']], {
      currentTemplates: ['a 1'],
    });

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['a <*>']);
    expect(gTxt).not.toHaveBeenCalled();
  });

  it('keeps the extraction shortcut for a single group without a hint', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ object: { template: 'a <*>', variables: [], confidence: 1 } }) as never,
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'm',
      apiKey: 'k',
    });

    await provider.extractTemplateBatches([['a 1']]);

    // The shortcut returns one template per group without the batch envelope.
    expect(gObj).toHaveBeenCalledTimes(1);
  });
});
