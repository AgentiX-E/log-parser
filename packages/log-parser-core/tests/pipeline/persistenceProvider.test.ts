import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import type { IPersistenceProvider } from '../../src/persistence/IPersistenceProvider.js';

/** A fully in-memory provider — sync, so it exercises the sync branch of the contract. */
class SyncProvider implements IPersistenceProvider {
  bytes: Uint8Array | null = null;
  saveCalls = 0;
  loadCalls = 0;

  saveState(state: Uint8Array): void {
    this.saveCalls += 1;
    this.bytes = state;
  }

  loadState(): Uint8Array | null {
    this.loadCalls += 1;
    return this.bytes;
  }
}

/** An async provider simulating a remote database (Postgres/Redis/S3/REST). */
class AsyncProvider implements IPersistenceProvider {
  bytes: Uint8Array | null = null;

  async saveState(state: Uint8Array): Promise<void> {
    await Promise.resolve();
    this.bytes = state;
  }

  async loadState(): Promise<Uint8Array | null> {
    await Promise.resolve();
    return this.bytes;
  }
}

const LOGS = [
  'Dec 10 07:07:38 LabSZ sshd[24206]: input_userauth_request: invalid user test9',
  'Dec 10 07:08:24 LabSZ sshd[24206]: Failed password for invalid user test9 from 183.62.39.52 port 6702 ssh2',
  'Dec 10 07:28:50 LabSZ sshd[24250]: Accepted password for root from 183.62.39.52 port 4888 ssh2',
  'Dec 10 07:32:23 LabSZ sshd[24323]: Received disconnect from 183.62.39.52: 11: disconnected by user',
  'Dec 10 07:39:46 LabSZ sshd[24435]: Invalid user admin from 61.177.172.19',
];

describe('LogParserPipeline persistence provider wiring', () => {
  it('persist() writes serialized state to an injected sync provider', async () => {
    const provider = new SyncProvider();
    const pipeline = new LogParserPipeline({ persistence: provider });
    pipeline.parseBatch(LOGS);

    await pipeline.persist();

    expect(provider.saveCalls).toBe(1);
    expect(provider.bytes).not.toBeNull();
    const json = new TextDecoder().decode(provider.bytes!);
    expect(JSON.parse(json).version).toBe('2.0.0');
  });

  it('restore() reads bytes from the provider and rebuilds state', async () => {
    const source = new LogParserPipeline();
    source.parseBatch(LOGS);

    const provider = new SyncProvider();
    provider.bytes = new TextEncoder().encode(source.serializeState());

    const target = new LogParserPipeline({ persistence: provider });
    const restored = await target.restore();

    expect(restored).toBe(true);
    expect(provider.loadCalls).toBe(1);
    expect(target.stats.templateCount).toBe(source.stats.templateCount);
  });

  it('restore() returns false when the provider holds no state', async () => {
    const provider = new SyncProvider();
    const pipeline = new LogParserPipeline({ persistence: provider });

    const restored = await pipeline.restore();

    expect(restored).toBe(false);
    expect(pipeline.stats.templateCount).toBe(0);
  });

  it('works end-to-end with an async (remote-style) provider', async () => {
    const provider = new AsyncProvider();
    const pipeline = new LogParserPipeline({ persistence: provider });
    pipeline.parseBatch(LOGS);

    await pipeline.persist();
    expect(provider.bytes).not.toBeNull();

    const restored = new LogParserPipeline({ persistence: provider });
    expect(await restored.restore()).toBe(true);
    expect(restored.stats.templateCount).toBe(pipeline.stats.templateCount);
  });

  it('persist()/restore() are safe no-ops when no provider is configured', async () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LOGS);

    await expect(pipeline.persist()).resolves.toBeUndefined();
    await expect(pipeline.restore()).resolves.toBe(false);
    expect(pipeline.stats.templateCount).toBeGreaterThan(0);
  });

  it('restored() factory builds a pipeline with state already loaded', async () => {
    const source = new LogParserPipeline();
    source.parseBatch(LOGS);
    const provider = new AsyncProvider();
    provider.bytes = new TextEncoder().encode(source.serializeState());

    const pipeline = await LogParserPipeline.restored({ persistence: provider });

    expect(pipeline.stats.templateCount).toBe(source.stats.templateCount);
  });
});
