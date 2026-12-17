/**
 * WebWorkerPipeline offloads log parsing to a Web Worker thread,
 * preventing the main UI thread from blocking during heavy parsing workloads.
 *
 * The Worker instance must import and use LogParserPipeline internally.
 * This class manages the Worker lifecycle and message dispatching.
 *
 * Calls are dispatched one at a time: a worker answers with a bare payload and
 * no request id, so two requests in flight would each resolve against whichever
 * response arrived first. Serialising them keeps the wire protocol unchanged
 * while guaranteeing that every caller receives its own result.
 */

/** One pending call and the resolver pair its promise was built with. */
interface PendingCall {
  readonly lines: string[];
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** Handed to `terminate()` so an in-flight call can be cancelled. */
interface ActiveCall {
  cancel(error: Error): void;
}

export class WebWorkerPipeline {
  #worker: Worker;
  #active: ActiveCall | null = null;
  #queue: PendingCall[] = [];
  #terminated = false;

  constructor(worker: Worker) {
    this.#worker = worker;
  }

  /**
   * Sends a batch of log lines to the worker for parsing.
   * Returns a promise that resolves with the parsed templates.
   *
   * Calls made while another call is in flight are queued and dispatched in
   * order as soon as the previous one settles, whether it resolved or failed.
   *
   * @param lines - Array of raw log lines to parse.
   * @returns Parsed result from the worker thread.
   */
  parse(lines: string[]): Promise<unknown> {
    if (this.#terminated) {
      return Promise.reject(new Error('WebWorkerPipeline is terminated'));
    }
    return new Promise((resolve, reject) => {
      const call: PendingCall = { lines, resolve, reject };
      if (this.#active) {
        this.#queue.push(call);
        return;
      }
      this.#dispatch(call);
    });
  }

  /**
   * Terminates the underlying Web Worker and frees resources.
   *
   * In-flight and queued calls are rejected with the same error rather than
   * left pending forever, and later calls fail fast.
   */
  terminate(): void {
    this.#terminated = true;
    this.#worker.terminate();

    const active = this.#active;
    this.#active = null;
    const queued = this.#queue.splice(0);
    const error = new Error('WebWorkerPipeline is terminated');
    for (const call of queued) call.reject(error);
    if (active) active.cancel(error);
  }

  #dispatch(call: PendingCall): void {
    const error = (message: string): Error => new Error(message);

    const cleanup = (): void => {
      this.#worker.removeEventListener('message', onMessage);
      this.#worker.removeEventListener('error', onError);
    };

    const settle = (failure: Error | null, value?: unknown): void => {
      cleanup();
      this.#active = null;
      if (failure) call.reject(failure);
      else call.resolve(value);
      this.#next();
    };

    const onMessage = (event: MessageEvent): void => {
      if (event.data?.error) settle(error(String(event.data.error)));
      else settle(null, event.data);
    };

    const onError = (event: ErrorEvent): void => {
      settle(error(`Worker error: ${event.message}`));
    };

    this.#active = {
      cancel: (failure: Error): void => {
        cleanup();
        call.reject(failure);
      },
    };
    this.#worker.addEventListener('message', onMessage);
    this.#worker.addEventListener('error', onError);
    try {
      this.#worker.postMessage({ type: 'parse', lines: call.lines });
    } catch (thrown) {
      settle(thrown instanceof Error ? thrown : error(String(thrown)));
    }
  }

  #next(): void {
    const call = this.#queue.shift();
    if (call) this.#dispatch(call);
  }
}
