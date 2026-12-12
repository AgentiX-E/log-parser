/**
 * Wire-level compatibility tests for a reasoning endpoint.
 *
 * A reasoning model is not a slower chat model. `deepseek-reasoner` refuses
 * `response_format`, spends completion budget on `reasoning_content` before it
 * writes anything the caller can use, and stops at `finish_reason: "length"` with a
 * half-written JSON object. None of those failures are visible to a test that mocks
 * the AI SDK, because they live in the HTTP exchange rather than in the SDK's return
 * value.
 *
 * These tests therefore stand up a real HTTP endpoint that speaks the chat-completions
 * protocol, hand the provider its URL, and assert both what is on the wire and what
 * survives it. Nothing is mocked: the SDK builds the request, the socket carries it,
 * and the provider parses the answer exactly as it would in production.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider } from '../../src/OpenAICompatibleProvider.js';

interface CapturedRequest {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

interface Endpoint {
  readonly baseURL: string;
  readonly requests: CapturedRequest[];
  close(): Promise<void>;
}

interface Reply {
  readonly status?: number;
  readonly content?: string;
  readonly finishReason?: string;
  readonly reasoning?: string;
  readonly usage?: Record<string, number>;
}

/** Answer shaped like one chat-completion, optionally with reasoning attached. */
function completion(reply: Reply): string {
  return JSON.stringify({
    id: 'chatcmpl-contract',
    object: 'chat.completion',
    created: 1_766_000_000,
    model: 'contract-model',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.content ?? '',
          ...(reply.reasoning === undefined ? {} : { reasoning_content: reply.reasoning }),
        },
        finish_reason: reply.finishReason ?? 'stop',
      },
    ],
    usage: reply.usage ?? { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });
}

/**
 * Stand up a chat-completions endpoint.
 *
 * `answer` receives the parsed request body and returns the reply, so a test can
 * branch on `response_format` the way a provider without structured output does.
 */
async function endpoint(answer: (body: Record<string, unknown>) => Reply): Promise<Endpoint> {
  const requests: CapturedRequest[] = [];
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      requests.push({ path: incoming.url ?? '', body });

      const reply = answer(body);
      const status = reply.status ?? 200;
      outgoing.writeHead(status, { 'content-type': 'application/json' });
      outgoing.end(
        status === 200
          ? completion(reply)
          : JSON.stringify({ error: { message: 'unsupported', type: 'invalid_request_error' } }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const open: Endpoint[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()));
});

async function start(answer: (body: Record<string, unknown>) => Reply): Promise<Endpoint> {
  const server = await endpoint(answer);
  open.push(server);
  return server;
}

describe('a reasoning endpoint', () => {
  it('still answers when the endpoint refuses response_format', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? { content: '{"template":"fail <*> from <IP>","variables":[],"confidence":0.9}' }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    const result = await provider.extractTemplate(['fail 3 times from 10.0.0.1']);

    expect(result.template).toBe('fail <*> from <IP>');
    expect(result.confidence).toBe(0.9);
    // One refused structured attempt, then the text answer.
    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]!.body['response_format']).toBeDefined();
    expect(server.requests[1]!.body['response_format']).toBeUndefined();
  });

  it('remembers the refusal instead of paying for it again on every batch', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? { content: '{"template":"a <*>","variables":[],"confidence":0.8}' }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    await provider.extractTemplate(['a 1']);
    await provider.extractTemplate(['a 2']);

    // 1 refused attempt + 2 text answers. Without the memory this is 4 requests, and
    // on a model that accepts the schema and then fails to honour it, each refused
    // attempt is a full prompt that produced nothing usable.
    expect(server.requests).toHaveLength(3);
    expect(server.requests.slice(1).every((r) => r.body['response_format'] === undefined)).toBe(
      true,
    );
  });

  it('reads an answer wrapped in prose and a code fence', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? {
            content:
              'Here is the template.\n\n```json\n' +
              '{"template":"user <*> logged in","variables":[],"confidence":0.85}\n' +
              '```\n\nLet me know if {you} need the variables too.',
          }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    const result = await provider.extractTemplate(['user alice logged in']);

    // The greedy first-brace-to-last-brace match used to span the two objects here and
    // fail to parse, so the whole message became the template.
    expect(result.template).toBe('user <*> logged in');
    expect(result.confidence).toBe(0.85);
  });

  it('treats a truncated answer as no answer', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? {
            content: '{"template":"checkout <*> failed after',
            finishReason: 'length',
          }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    const result = await provider.extractTemplate(['checkout 42 failed after 3 retries']);

    // A half-written template must never reach the pipeline: it would be adopted as a
    // literal and quoted back as an answer. No template is a defined outcome.
    expect(result.template).toBe('');
    expect(result.confidence).toBe(0);
    expect(result.variables).toEqual([]);
  });

  it('ignores reasoning_content when it contains braces', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? {
            content: '{"template":"<*> ready","variables":[],"confidence":0.7}',
            reasoning: 'I should emit {"template":"wrong"} but that is not the answer.',
          }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    const result = await provider.extractTemplate(['server ready']);

    expect(result.template).toBe('<*> ready');
  });

  it('sends the configured output budget so reasoning cannot crowd out the answer', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? { content: '{"template":"x","variables":[],"confidence":1}' }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
      maxOutputTokens: 2_048,
    });

    await provider.extractTemplate(['x']);

    expect(server.requests.at(-1)!.body['max_tokens']).toBe(2_048);
  });

  it('aligns a batch by index when the model answers out of order', async () => {
    const server = await start((body) =>
      body['response_format'] === undefined
        ? {
            content: JSON.stringify({
              groups: [
                { index: 1, template: 'second <*>', variables: [], confidence: 0.9 },
                { index: 0, template: 'first <*>', variables: [], confidence: 0.9 },
              ],
            }),
            reasoning: 'Considering both groups {"ignored":true}',
          }
        : { status: 400 },
    );
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      apiKey: 'test',
      baseURL: server.baseURL,
    });

    const batch = await provider.extractTemplateBatches([['first 1'], ['second 2']]);

    expect(batch.templates.map((template) => template.template)).toEqual([
      'first <*>',
      'second <*>',
    ]);
  });
});
