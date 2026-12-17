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

  it('treats an unbalanced payload as no answer, not as a template', async () => {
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
    // This used to return the broken text as a template at 0.5 confidence. A bracket
    // that never closes is a truncated payload, and a payload is not a template: the
    // pipeline would have adopted `{not valid: json}` as a literal.
    expect(r.template).toBe('');
    expect(r.confidence).toBe(0);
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

  it('fallback: a JSON envelope with no template field is no answer', async () => {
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
    // The envelope is not the answer. Returning it quoted the whole object back as a
    // template with 0.8 confidence, which reads as a confident answer and is not one.
    expect(r.template).toBe('');
    expect(r.confidence).toBe(0);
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

/**
 * Reading an answer is where a reasoning model differs most from a chat model: the
 * payload arrives late, inside prose, or not at all. These cases pin every outcome,
 * because each one used to collapse into "the whole message is the template".
 */
describe('OpenAICompatibleProvider answer reading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const provider = () =>
    new OpenAICompatibleProvider({ provider: 'deepseek', model: 'reasoner', apiKey: 'k' });

  async function readAnswerFrom(
    text: string,
    finishReason = 'stop',
  ): Promise<{ template: string; confidence: number }> {
    gObj.mockRejectedValueOnce(new Error('no structured output'));
    gTxt.mockResolvedValueOnce({ text, finishReason, usage: undefined } as never);
    const result = await provider().extractTemplate(['l']);
    return { template: result.template, confidence: result.confidence };
  }

  it('reads the first balanced object and ignores a second', async () => {
    const result = await readAnswerFrom(
      '{"template":"first <*>","variables":[],"confidence":0.9} then {"b":2}',
    );

    expect(result.template).toBe('first <*>');
    expect(result.confidence).toBe(0.9);
  });

  it('ignores a brace inside a string', async () => {
    const result = await readAnswerFrom(
      String.raw`{"template":"a \"}\" b","variables":[],"confidence":0.9}`,
    );

    expect(result.template).toBe('a "}" b');
  });

  it('skips a code fence that does not contain an object', async () => {
    const result = await readAnswerFrom(
      '```\nnot json at all\n```\n{"template":"after <*>","variables":[],"confidence":0.8}',
    );

    expect(result.template).toBe('after <*>');
  });

  it('refuses a balanced payload that is not valid JSON', async () => {
    const result = await readAnswerFrom('{template: no quotes}');

    expect(result.template).toBe('');
    expect(result.confidence).toBe(0);
  });

  it('refuses an empty answer', async () => {
    const result = await readAnswerFrom('   ');

    expect(result.template).toBe('');
    expect(result.confidence).toBe(0);
  });

  it('keeps prose as a template at 0.7', async () => {
    const result = await readAnswerFrom('user <*> logged in\n');

    expect(result.template).toBe('user <*> logged in');
    expect(result.confidence).toBe(0.7);
  });
});

/**
 * The refusal memory is a cost lever: an endpoint that answers 400 to the schema
 * pays for that refusal on every batch unless the provider remembers it. It is also
 * a quality lever in reverse, so the cases it must *not* remember are pinned here.
 */
describe('OpenAICompatibleProvider structured-output memory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const provider = () =>
    new OpenAICompatibleProvider({ provider: 'deepseek', model: 'reasoner', apiKey: 'k' });

  function textAnswer(): void {
    gTxt.mockResolvedValue({
      text: '{"template":"a <*>","variables":[],"confidence":0.9}',
      usage: undefined,
      finishReason: 'stop',
    } as never);
  }

  it('remembers a refusal that names the feature', async () => {
    textAnswer();
    gObj.mockRejectedValue(new Error('response_format is not supported'));

    const model = provider();
    await model.extractTemplate(['a 1']);
    await model.extractTemplate(['a 2']);

    expect(gObj).toHaveBeenCalledTimes(1);
    expect(gTxt).toHaveBeenCalledTimes(2);
  });

  it('remembers an HTTP refusal by status code', async () => {
    textAnswer();
    gObj.mockRejectedValue(Object.assign(new Error('unsupported'), { statusCode: 404 }));

    const model = provider();
    await model.extractTemplate(['a 1']);
    await model.extractTemplate(['a 2']);

    expect(gObj).toHaveBeenCalledTimes(1);
  });

  it('remembers a model that accepts the schema and answers nothing parseable', async () => {
    textAnswer();
    gObj.mockRejectedValue(
      Object.assign(new Error('no object'), { name: 'AI_NoObjectGeneratedError' }),
    );

    const model = provider();
    await model.extractTemplate(['a 1']);
    await model.extractTemplate(['a 2']);

    expect(gObj).toHaveBeenCalledTimes(1);
  });

  it('does not remember a transient failure', async () => {
    textAnswer();
    gObj
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockRejectedValueOnce(new Error('socket hang up'));

    const model = provider();
    await model.extractTemplate(['a 1']);
    await model.extractTemplate(['a 2']);

    // One rate limit must not downgrade the whole run: the schema is retried.
    expect(gObj).toHaveBeenCalledTimes(2);
  });

  it('does not remember a failure that carries no message string', async () => {
    textAnswer();
    gObj.mockRejectedValue({ statusCode: 429 });

    const model = provider();
    await model.extractTemplate(['a 1']);
    await model.extractTemplate(['a 2']);

    expect(gObj).toHaveBeenCalledTimes(2);
  });

  it('ignores a non-object rejection value', async () => {
    textAnswer();
    gObj.mockRejectedValue('boom');

    const model = provider();
    await model.extractTemplate(['a 1']);

    expect(gTxt).toHaveBeenCalledTimes(1);
  });
});

/**
 * The batch path repeats the single-group contract: same refusal rules, same memory,
 * and the budget travels with it.
 */
describe('OpenAICompatibleProvider batch contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const provider = (maxOutputTokens?: number) =>
    new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'reasoner',
      apiKey: 'k',
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });

  it('passes the output budget to both calls', async () => {
    gObj.mockRejectedValue(Object.assign(new Error('unsupported'), { statusCode: 400 }));
    gTxt.mockResolvedValueOnce({
      text: '{"groups":[{"index":0,"template":"a <*>","confidence":0.9}]}',
      usage: undefined,
      finishReason: 'stop',
    } as never);

    await provider(1_024).extractTemplateBatches([['a 1']]);

    expect(gObj).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 1_024 }));
    expect(gTxt).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 1_024 }));
  });

  it('remembers a batch refusal too', async () => {
    gTxt.mockResolvedValue({
      text: '{"groups":[{"index":0,"template":"a <*>","confidence":0.9}]}',
      usage: undefined,
      finishReason: 'stop',
    } as never);
    gObj.mockRejectedValue(Object.assign(new Error('unsupported'), { statusCode: 400 }));

    const model = provider();
    await model.extractTemplateBatches([['a 1']]);
    await model.extractTemplateBatches([['a 2']]);

    expect(gObj).toHaveBeenCalledTimes(1);
  });

  it('returns no templates for a truncated batch', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: '{"groups":[{"index":0,"template":"a <*>","confidence":0.9},{"index":1,"templ',
      usage: undefined,
      finishReason: 'length',
    } as never);

    const result = await provider().extractTemplateBatches([['a 1'], ['b 2']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['', '']);
  });

  it('returns no templates when the batch answer has no object', async () => {
    gObj.mockRejectedValueOnce(new Error('fail'));
    gTxt.mockResolvedValueOnce({
      text: 'I cannot help with that.',
      usage: undefined,
      finishReason: 'stop',
    } as never);

    const result = await provider().extractTemplateBatches([['a 1'], ['b 2']]);

    expect(result.templates.map((entry) => entry.template)).toStrictEqual(['', '']);
  });

  it('rejects an output budget that is not a positive integer', () => {
    expect(() => provider(0)).toThrow('maxOutputTokens must be a positive integer');
    expect(() => provider(1.5)).toThrow('maxOutputTokens must be a positive integer');
  });
});

describe('OpenAICompatibleProvider.adjudicatePositions', () => {
  const requests = [
    { template: 'Changing <*> acls to: yarn,curi', samples: ['Changing view acls to: yarn,curi'] },
    { template: 'Server <*>', samples: ['Server environment:user.dir=/'] },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns no results for an empty request list without calling the model', async () => {
    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).adjudicatePositions([]);
    expect(result.results).toEqual([]);
    expect(gObj).not.toHaveBeenCalled();
  });

  it('aligns structured answers by id and drops invalid indexes', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: {
          results: [
            { id: 1, variables: [1, 99, 1.5] },
            { id: 0, variables: [1, 4, 1] },
            { id: 0, variables: [0] },
            { id: 5, variables: [0] },
          ],
        },
        usage: { promptTokens: 100, completionTokens: 20 },
      }) as never,
    );

    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).adjudicatePositions(requests);

    expect(result.results).toEqual([{ variablePositions: [1, 4] }, { variablePositions: [1] }]);
    expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 20 });
    expect(gObj).toHaveBeenCalledWith(
      expect.objectContaining({
        system: expect.stringContaining('position classifier'),
        temperature: 0,
      }),
    );
  });

  it('rethrows an aborted call instead of retrying as text', async () => {
    gObj.mockRejectedValueOnce(
      Object.assign(new Error('request timed out'), { name: 'AbortError' }),
    );
    const model = new OpenAICompatibleProvider({ provider: 'ollama', model: 'q' });
    await expect(model.adjudicatePositions(requests)).rejects.toThrow('request timed out');
    expect(gTxt).not.toHaveBeenCalled();
  });

  it('falls back to text output when structured output is unsupported and remembers it', async () => {
    gObj.mockRejectedValueOnce(Object.assign(new Error('unsupported'), { statusCode: 400 }));
    gTxt.mockResolvedValue({
      text: '{"results":[{"id":0,"variables":[4]},{"id":1,"variables":[1]}]}',
      usage: { promptTokens: 40, completionTokens: 10 },
      finishReason: 'stop',
    } as never);

    const model = new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
      maxOutputTokens: 256,
    });
    const first = await model.adjudicatePositions(requests);
    expect(first.results).toEqual([{ variablePositions: [4] }, { variablePositions: [1] }]);
    expect(first.usage).toEqual({ promptTokens: 40, completionTokens: 10 });

    const second = await model.adjudicatePositions(requests);
    expect(second.results).toHaveLength(2);
    expect(gObj).toHaveBeenCalledTimes(1);
  });

  it('keeps empty answers for truncated, payload-less or malformed text replies', async () => {
    gObj.mockRejectedValue(new Error('unsupported'));
    const model = new OpenAICompatibleProvider({ provider: 'ollama', model: 'q' });

    gTxt.mockResolvedValueOnce({ text: '{"results":[{"id":0', finishReason: 'length' } as never);
    expect((await model.adjudicatePositions(requests)).results).toEqual([
      { variablePositions: [] },
      { variablePositions: [] },
    ]);

    gTxt.mockResolvedValueOnce({ text: 'no json here', finishReason: 'stop' } as never);
    expect((await model.adjudicatePositions(requests)).results).toEqual([
      { variablePositions: [] },
      { variablePositions: [] },
    ]);

    gTxt.mockResolvedValueOnce({ text: '{broken}', finishReason: 'stop' } as never);
    expect((await model.adjudicatePositions(requests)).results).toEqual([
      { variablePositions: [] },
      { variablePositions: [] },
    ]);

    gTxt.mockResolvedValueOnce({ text: '{"answer":1}', finishReason: 'stop' } as never);
    expect((await model.adjudicatePositions(requests)).results).toEqual([
      { variablePositions: [] },
      { variablePositions: [] },
    ]);
  });

  it('tolerates answers without variables or id and passes the output budget', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({
        object: { results: [{ id: 0 }, { variables: [1] }] },
        usage: { promptTokens: 5, completionTokens: 1 },
      }) as never,
    );
    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
      maxOutputTokens: 512,
    }).adjudicatePositions(requests);
    expect(result.results).toEqual([{ variablePositions: [] }, { variablePositions: [] }]);
    expect(gObj).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 512 }));
  });

  it('handles an empty template as having no token positions', async () => {
    gObj.mockResolvedValueOnce(
      mockObj({ object: { results: [{ id: 0, variables: [0] }] } }) as never,
    );
    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).adjudicatePositions([{ template: '   ', samples: [] }]);
    expect(result.results).toEqual([{ variablePositions: [] }]);
  });
});

describe('OpenAICompatibleProvider.auditConventions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns no suspects for an empty list without calling the model', async () => {
    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).auditConventions([]);
    expect(result.suspectIndices).toEqual([]);
    expect(gObj).not.toHaveBeenCalled();
  });

  it('validates indexes, caps suspects and carries usage', async () => {
    const many = Array.from({ length: 15 }, (_, index) => index);
    gObj.mockResolvedValueOnce(
      mockObj({
        object: { indices: [999, -1, 1.5, 2, ...many] },
        usage: { promptTokens: 80, completionTokens: 10 },
      }) as never,
    );
    const result = await new OpenAICompatibleProvider({
      provider: 'ollama',
      model: 'q',
    }).auditConventions(['a <*>', 'b <*>', 'c <*>', 'd <*>']);
    expect(result.suspectIndices).toEqual([0, 1, 2, 3]);
    expect(result.usage).toEqual({ promptTokens: 80, completionTokens: 10 });
    expect(gObj).toHaveBeenCalledWith(
      expect.objectContaining({ system: expect.stringContaining('audit'), temperature: 0 }),
    );
  });

  it('rethrows an aborted call instead of falling back to text', async () => {
    gObj.mockRejectedValueOnce(
      Object.assign(new Error('request timed out'), { name: 'AbortError' }),
    );
    const model = new OpenAICompatibleProvider({ provider: 'ollama', model: 'q' });
    await expect(model.auditConventions(['a <*>'])).rejects.toThrow('request timed out');
    expect(gTxt).not.toHaveBeenCalled();
  });

  it('falls back to text and keeps empty suspects on truncated or malformed replies', async () => {
    gObj.mockRejectedValue(new Error('unsupported'));
    const model = new OpenAICompatibleProvider({ provider: 'ollama', model: 'q' });

    gTxt.mockResolvedValueOnce({
      text: '{"indices":[1]}',
      finishReason: 'stop',
      usage: { promptTokens: 20, completionTokens: 3 },
    } as never);
    expect((await model.auditConventions(['a', 'b'])).suspectIndices).toEqual([1]);

    gTxt.mockResolvedValueOnce({ text: '{"indices":[0', finishReason: 'length' } as never);
    expect((await model.auditConventions(['a', 'b'])).suspectIndices).toEqual([]);

    gTxt.mockResolvedValueOnce({ text: 'no json', finishReason: 'stop' } as never);
    expect((await model.auditConventions(['a', 'b'])).suspectIndices).toEqual([]);

    gTxt.mockResolvedValueOnce({ text: '{broken}', finishReason: 'stop' } as never);
    expect((await model.auditConventions(['a', 'b'])).suspectIndices).toEqual([]);

    gTxt.mockResolvedValueOnce({ text: '{"indices":"x"}', finishReason: 'stop' } as never);
    expect((await model.auditConventions(['a', 'b'])).suspectIndices).toEqual([]);
  });
});
