import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WebWorkerPipeline } from '../src/WebWorkerPipeline.js';

describe('WebWorkerPipeline', () => {
  let mockWorker: Worker;

  beforeEach(() => {
    mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
    } as unknown as Worker;
  });

  it('terminate calls worker.terminate', () => {
    const pipeline = new WebWorkerPipeline(mockWorker);
    pipeline.terminate();
    expect(mockWorker.terminate).toHaveBeenCalledOnce();
  });

  it('parse sends correct message to worker', () => {
    const pipeline = new WebWorkerPipeline(mockWorker);
    const lines = ['log1', 'log2', 'log3'];
    pipeline.parse(lines);

    expect(mockWorker.addEventListener).toHaveBeenCalledWith('message', expect.any(Function));
    expect(mockWorker.addEventListener).toHaveBeenCalledWith('error', expect.any(Function));
    expect(mockWorker.postMessage).toHaveBeenCalledWith({ type: 'parse', lines });
  });

  it('parse resolves with worker response', async () => {
    const pipeline = new WebWorkerPipeline(mockWorker);

    // Capture the message handler so we can trigger it
    let messageHandler: ((event: MessageEvent) => void) | null = null;
    (mockWorker.addEventListener as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, handler: unknown) => {
        if (event === 'message') {
          messageHandler = handler as (event: MessageEvent) => void;
        }
      },
    );

    const parsePromise = pipeline.parse(['log1']);
    // Simulate worker response
    expect(messageHandler).not.toBeNull();
    messageHandler!({ data: { templates: [{ template: 'test', count: 1 }] } } as MessageEvent);

    const result = await parsePromise;
    expect(result).toEqual({ templates: [{ template: 'test', count: 1 }] });
  });

  it('parse rejects on worker error response', async () => {
    const pipeline = new WebWorkerPipeline(mockWorker);

    let messageHandler: ((event: MessageEvent) => void) | null = null;
    (mockWorker.addEventListener as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, handler: unknown) => {
        if (event === 'message') {
          messageHandler = handler as (event: MessageEvent) => void;
        }
      },
    );

    const parsePromise = pipeline.parse(['bad']);
    messageHandler!({ data: { error: 'Something went wrong' } } as MessageEvent);

    await expect(parsePromise).rejects.toThrow('Something went wrong');
  });

  it('parse rejects on worker error event', async () => {
    const pipeline = new WebWorkerPipeline(mockWorker);

    let errorHandler: ((event: ErrorEvent) => void) | null = null;
    (mockWorker.addEventListener as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, handler: unknown) => {
        if (event === 'error') {
          errorHandler = handler as (event: ErrorEvent) => void;
        }
      },
    );

    const parsePromise = pipeline.parse(['log1']);
    errorHandler!({ message: 'Script error' } as ErrorEvent);

    await expect(parsePromise).rejects.toThrow('Worker error: Script error');
  });

  it('parse cleans up listeners after resolution', async () => {
    const pipeline = new WebWorkerPipeline(mockWorker);

    let messageHandler: ((event: MessageEvent) => void) | null = null;
    (mockWorker.addEventListener as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, handler: unknown) => {
        if (event === 'message') {
          messageHandler = handler as (event: MessageEvent) => void;
        }
      },
    );

    const parsePromise = pipeline.parse(['log1']);
    messageHandler!({ data: { result: 'ok' } } as MessageEvent);
    await parsePromise;

    // Listeners should be removed after response
    expect(mockWorker.removeEventListener).toHaveBeenCalledWith('message', expect.any(Function));
    expect(mockWorker.removeEventListener).toHaveBeenCalledWith('error', expect.any(Function));
  });
});

/**
 * A worker double with real listener semantics: it records subscriptions and
 * delivers events to them, so concurrency and cleanup can be exercised without
 * mocking the class under test.
 */
class RecordingWorker {
  readonly messages: unknown[] = [];
  readonly listeners: Array<{ type: string; handler: (event: unknown) => void }> = [];
  terminated = false;
  throwOnPost: unknown = null;

  postMessage(message: unknown): void {
    if (this.throwOnPost) throw this.throwOnPost;
    this.messages.push(message);
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.push({ type, handler });
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    const index = this.listeners.findIndex((l) => l.type === type && l.handler === handler);
    if (index >= 0) this.listeners.splice(index, 1);
  }

  terminate(): void {
    this.terminated = true;
  }

  count(type: string): number {
    return this.listeners.filter((l) => l.type === type).length;
  }

  emit(type: string, event: unknown): void {
    for (const listener of [...this.listeners]) {
      if (listener.type === type) listener.handler(event);
    }
  }
}

describe('WebWorkerPipeline — concurrent calls and lifecycle', () => {
  it('serialises concurrent calls so each response reaches its own caller', async () => {
    const worker = new RecordingWorker();
    const pipeline = new WebWorkerPipeline(worker as unknown as Worker);

    const first = pipeline.parse(['first']);
    const second = pipeline.parse(['second']);

    expect(worker.messages).toEqual([{ type: 'parse', lines: ['first'] }]);

    worker.emit('message', { data: { result: 'first-result' } });
    await expect(first).resolves.toEqual({ result: 'first-result' });

    expect(worker.messages).toEqual([
      { type: 'parse', lines: ['first'] },
      { type: 'parse', lines: ['second'] },
    ]);

    worker.emit('message', { data: { result: 'second-result' } });
    await expect(second).resolves.toEqual({ result: 'second-result' });
    expect(worker.listeners).toHaveLength(0);
  });

  it('keeps dispatching the next call after a queued call fails', async () => {
    const worker = new RecordingWorker();
    const pipeline = new WebWorkerPipeline(worker as unknown as Worker);

    const first = pipeline.parse(['first']);
    const second = pipeline.parse(['second']);

    worker.emit('message', { data: { error: 'boom' } });
    await expect(first).rejects.toThrow('boom');

    expect(worker.messages).toHaveLength(2);
    worker.emit('message', { data: null });
    await expect(second).resolves.toBeNull();
  });

  it('resolves a null payload as a null response', async () => {
    const worker = new RecordingWorker();
    const pipeline = new WebWorkerPipeline(worker as unknown as Worker);

    const result = pipeline.parse(['line']);
    worker.emit('message', { data: null });
    await expect(result).resolves.toBeNull();
  });

  it('rejects and removes its listeners when postMessage throws', async () => {
    const worker = new RecordingWorker();
    worker.throwOnPost = new Error('DataCloneError');
    const pipeline = new WebWorkerPipeline(worker as unknown as Worker);

    await expect(pipeline.parse(['bad'])).rejects.toThrow('DataCloneError');
    expect(worker.listeners).toHaveLength(0);

    worker.throwOnPost = 'not-an-error';
    await expect(pipeline.parse(['bad'])).rejects.toThrow('not-an-error');
    expect(worker.listeners).toHaveLength(0);

    worker.throwOnPost = null;
    const ok = pipeline.parse(['good']);
    worker.emit('message', { data: { ok: true } });
    await expect(ok).resolves.toEqual({ ok: true });
  });

  it('rejects in-flight and queued calls when terminated and refuses new ones', async () => {
    const worker = new RecordingWorker();
    const pipeline = new WebWorkerPipeline(worker as unknown as Worker);

    const first = pipeline.parse(['first']);
    const second = pipeline.parse(['second']);
    pipeline.terminate();

    expect(worker.terminated).toBe(true);
    await expect(first).rejects.toThrow(/terminated/i);
    await expect(second).rejects.toThrow(/terminated/i);
    expect(worker.listeners).toHaveLength(0);
    await expect(pipeline.parse(['after'])).rejects.toThrow(/terminated/i);
    expect(worker.messages).toHaveLength(1);
  }, 1000);
});
