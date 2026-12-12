import type { MissEvent } from './PartitioningEngine.js';

export interface MissAccumulatorConfig {
  readonly maxSize: number;
  readonly maxWaitMs: number;
  /** Optional error handler — invoked when batch processing fails. */
  readonly onError?: (error: Error) => void;
}

/**
 * Batch accumulator for log messages that the data plane couldn't match.
 *
 * Queues "miss" events and flushes them in batches when either:
 * - The batch reaches maxSize entries, OR
 * - maxWaitMs milliseconds have elapsed since the first queued event
 *
 * `flush()` is **awaited-safe**: concurrent callers join one serialized chain,
 * and a flush that arrives while another is running drains whatever the running
 * flush did not consume. The previous implementation returned immediately when a
 * flush was in progress, so `pipeline.flush()` could resolve while events were
 * still queued — a data-loss window that this design removes.
 */
export class MissAccumulator {
  private buffer: MissEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private chain: Promise<void> = Promise.resolve();
  private readonly onError: (error: Error) => void;

  constructor(
    private readonly config: MissAccumulatorConfig,
    private readonly onBatchReady: (batch: readonly MissEvent[]) => Promise<void>,
  ) {
    this.onError =
      config.onError ??
      ((error: Error) => {
        // The stack, not just the message. A message-only line is what turned a
        // production crash into an afternoon of local reproduction: the CI log
        // said "Cannot read properties of undefined (reading 'delete')" and
        // nothing about which call site.
        console.error('[MissAccumulator] Batch processing error:', error.stack ?? error.message);
      });
  }

  /** Push a miss event into the accumulator. Triggers flush if batch is full. */
  push(event: MissEvent): void {
    this.buffer.push(event);
    if (this.buffer.length >= this.config.maxSize) {
      this.clearTimer();
      void this.flush().catch(this.onError);
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        void this.flush().catch(this.onError);
      }, this.config.maxWaitMs);
    }
  }

  /**
   * Force-flush the current buffer, waiting for any in-flight flush first.
   *
   * Resolves only when nothing is queued and no batch is being processed.
   */
  async flush(): Promise<void> {
    this.clearTimer();
    this.chain = this.chain.then(async () => {
      // Drain whatever is buffered at the time this link runs. Loop because the
      // batch handler may itself enqueue more misses (e.g. re-queued residuals).
      let guard = 0;
      while (this.buffer.length > 0 && guard < 1000) {
        guard += 1;
        const batch = this.buffer.splice(0);
        this.flushing = true;
        try {
          await this.onBatchReady(batch);
        } catch (error) {
          this.onError(error instanceof Error ? error : new Error(String(error)));
        } finally {
          this.flushing = false;
        }
      }
    });
    await this.chain;
  }

  /** Number of events currently queued. */
  get pending(): number {
    return this.buffer.length;
  }

  /** Whether a flush operation is currently in progress. */
  get isFlushing(): boolean {
    return this.flushing;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
