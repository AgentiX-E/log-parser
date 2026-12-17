/**
 * A provider call must be bounded in time.
 *
 * A production run hung for two hours and forty-eight minutes on one stalled HTTP
 * response: the request header reached the endpoint, the body never arrived, and the
 * SDK waited forever because no timeout was configured. The failure mode is not a
 * wrong answer, it is no answer at all — the pipeline never gets the chance to fall
 * back to the deterministic template it already had.
 *
 * This test stands up a real socket that accepts a request and never replies, then
 * asserts that the provider gives up within its configured budget and reports the
 * timeout as an error the batch parser can degrade from.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider } from '../../src/OpenAICompatibleProvider.js';

interface Stalled {
  readonly baseURL: string;
  readonly requests: number;
  readonly server: Server;
  readonly sockets: Socket[];
}

function stalledEndpoint(): Promise<Stalled> {
  const sockets: Socket[] = [];
  let requests = 0;
  const server = createServer((incoming, outgoing) => {
    // `/warm` answers immediately so the global HTTP pool has a live socket to
    // this origin before the timed call starts; without it a busy runner can
    // spend the whole request budget in connection setup and abort before the
    // request is counted, which says nothing about retries.
    if (incoming.url === '/warm') {
      incoming.resume();
      outgoing.writeHead(204).end();
      return;
    }
    requests++;
    // Accept the request and never answer it: the socket stays open until the
    // provider aborts or the test tears it down.
    incoming.resume();
  });
  server.on('connection', (socket) => sockets.push(socket));
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        baseURL: `http://127.0.0.1:${port}/v1`,
        get requests() {
          return requests;
        },
        server,
        sockets,
      });
    });
  });
}

/** Open (and keep alive) one pooled connection to the stalled origin. */
async function warmConnection(server: Stalled): Promise<void> {
  const response = await fetch(`${server.baseURL.replace(/\/v1$/, '')}/warm`);
  await response.arrayBuffer();
}

const open: Stalled[] = [];

afterEach(async () => {
  await Promise.all(
    open.splice(0).map(
      (endpoint) =>
        new Promise<void>((resolve) => {
          for (const socket of endpoint.sockets) socket.destroy();
          endpoint.server.close(() => resolve());
        }),
    ),
  );
});

describe('a stalled provider response', () => {
  it('is abandoned after the configured timeout instead of waiting forever', async () => {
    const server = await stalledEndpoint();
    open.push(server);
    await warmConnection(server);
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'test',
      baseURL: server.baseURL,
      requestTimeoutMs: 500,
    });

    const startedAt = Date.now();
    await expect(provider.extractTemplate(['server ready'])).rejects.toThrow(/timed out|abort/i);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(3_000);
    // One attempt, not a structured attempt followed by a text retry that hangs again.
    expect(server.requests).toBe(1);
  });

  it('does not hang a batch either', async () => {
    const server = await stalledEndpoint();
    open.push(server);
    const provider = new OpenAICompatibleProvider({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'test',
      baseURL: server.baseURL,
      requestTimeoutMs: 150,
    });

    const startedAt = Date.now();
    await expect(provider.extractTemplateBatches([['a 1'], ['b 2']])).rejects.toThrow(
      /timed out|abort/i,
    );

    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it('rejects a timeout that is not a positive integer at construction', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        () =>
          new OpenAICompatibleProvider({
            provider: 'ollama',
            model: 'qwen2.5:7b',
            requestTimeoutMs: bad,
          }),
      ).toThrow(/requestTimeoutMs/);
    }
  });

  it('accepts a missing timeout and a positive integer', () => {
    expect(new OpenAICompatibleProvider({ provider: 'ollama', model: 'qwen2.5:7b' }).modelId).toBe(
      'ollama/qwen2.5:7b',
    );
    expect(
      new OpenAICompatibleProvider({
        provider: 'ollama',
        model: 'qwen2.5:7b',
        requestTimeoutMs: 30_000,
      }).modelId,
    ).toBe('ollama/qwen2.5:7b');
  });
});
