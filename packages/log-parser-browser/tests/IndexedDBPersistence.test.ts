/**
 * IndexedDBPersistence tests using fake-indexeddb.
 *
 * fake-indexeddb provides an in-memory IndexedDB implementation backed by
 * the same real IDB classes — no native DOM required.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IndexedDBPersistence } from '../src/IndexedDBPersistence.js';

describe('IndexedDBPersistence', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  beforeEach(() => {
    // Reset fake-indexeddb state between tests
    indexedDB = new IDBFactory();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    indexedDB = new IDBFactory();
    vi.restoreAllMocks();
  });

  it('init creates the database and object store', async () => {
    const persistence = new IndexedDBPersistence();
    expect(persistence.isInitialized()).toBe(false);

    await persistence.init();
    expect(persistence.isInitialized()).toBe(true);
  });

  it('save and load roundtrip preserves data', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    const data = encoder.encode('{"version": 1, "clusters": []}');
    await persistence.saveState(data);

    const loaded = await persistence.loadState();
    expect(loaded).not.toBeNull();
    expect(decoder.decode(loaded!)).toBe('{"version": 1, "clusters": []}');
  });

  it('save and load handles binary data', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    const binaryData = new Uint8Array([0x00, 0x01, 0xfe, 0xff, 0x42]);
    await persistence.saveState(binaryData);

    const loaded = await persistence.loadState();
    expect(loaded).not.toBeNull();
    expect(Array.from(loaded!)).toEqual([0x00, 0x01, 0xfe, 0xff, 0x42]);
  });

  it('load returns null when no state stored', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    const loaded = await persistence.loadState();
    expect(loaded).toBeNull();
  });

  it('load returns null when not initialized', async () => {
    const persistence = new IndexedDBPersistence();
    const loaded = await persistence.loadState();
    expect(loaded).toBeNull();
  });

  it('save throws when not initialized', async () => {
    const persistence = new IndexedDBPersistence();
    const data = encoder.encode('test');
    await expect(persistence.saveState(data)).rejects.toThrow('not initialized');
  });

  it('double init is safe and maintains initialized state', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();
    await persistence.init();
    expect(persistence.isInitialized()).toBe(true);
  });

  it('save overwrites previous state', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    await persistence.saveState(encoder.encode('old-state'));
    await persistence.saveState(encoder.encode('new-state'));

    const loaded = await persistence.loadState();
    expect(decoder.decode(loaded!)).toBe('new-state');
  });

  it('load after save across multiple calls preserves last state', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    for (let i = 0; i < 5; i++) {
      await persistence.saveState(encoder.encode(`state-${i}`));
    }

    const loaded = await persistence.loadState();
    expect(decoder.decode(loaded!)).toBe('state-4');
  });

  it('save empty Uint8Array works', async () => {
    const persistence = new IndexedDBPersistence();
    await persistence.init();

    await persistence.saveState(new Uint8Array(0));
    const loaded = await persistence.loadState();
    expect(loaded).not.toBeNull();
    expect(loaded!.byteLength).toBe(0);
  });

  it('init rejects when IndexedDB open fails', async () => {
    // Mock indexedDB.open to fail after persistence is created
    const fakeRequest = {
      result: null as unknown as IDBDatabase,
      error: new DOMException('Blocked', 'AbortError'),
      onsuccess: null as unknown as ((ev: Event) => void) | null,
      onerror: null as unknown as ((ev: Event) => void) | null,
      onupgradeneeded: null as unknown as (() => void) | null,
    };

    // Override with a spy that returns the fake request and fires onerror
    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      // Schedule error callback after the listener is attached
      queueMicrotask(() => {
        if (fakeRequest.onerror) {
          fakeRequest.onerror({} as Event);
        }
      });
      return fakeRequest as unknown as IDBOpenDBRequest;
    });

    const persistence = new IndexedDBPersistence();
    await expect(persistence.init()).rejects.toThrow('Request failed');

    openSpy.mockRestore();
  });

  it('init rejects when IndexedDB open fails with null error', async () => {
    // Mock with null error to test the 'unknown error' fallback message
    const fakeRequest = {
      result: null as unknown as IDBDatabase,
      error: null as unknown as DOMException,
      onsuccess: null as unknown as ((ev: Event) => void) | null,
      onerror: null as unknown as ((ev: Event) => void) | null,
      onupgradeneeded: null as unknown as (() => void) | null,
    };

    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      queueMicrotask(() => {
        if (fakeRequest.onerror) {
          fakeRequest.onerror({} as Event);
        }
      });
      return fakeRequest as unknown as IDBOpenDBRequest;
    });

    const persistence = new IndexedDBPersistence();
    await expect(persistence.init()).rejects.toThrow('unknown error');

    openSpy.mockRestore();
  });

  it('isInitialized returns false before init and true after', async () => {
    const persistence = new IndexedDBPersistence();
    expect(persistence.isInitialized()).toBe(false);
    expect(persistence.isInitialized()).toBe(false); // Call twice for good measure

    await persistence.init();
    expect(persistence.isInitialized()).toBe(true);
    expect(persistence.isInitialized()).toBe(true); // Call twice for good measure
  });

  it('init rejects with unknown error when request.error has no message', async () => {
    const fakeRequest = {
      result: null as unknown as IDBDatabase,
      error: {
        get message(): string | undefined {
          return undefined;
        },
      } as DOMException,
      onsuccess: null as unknown as ((ev: Event) => void) | null,
      onerror: null as unknown as ((ev: Event) => void) | null,
      onupgradeneeded: null as unknown as (() => void) | null,
    };
    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      queueMicrotask(() => {
        if (fakeRequest.onerror) fakeRequest.onerror({} as Event);
      });
      return fakeRequest as unknown as IDBOpenDBRequest;
    });
    const persistence = new IndexedDBPersistence();
    await expect(persistence.init()).rejects.toThrow('unknown error');
    openSpy.mockRestore();
  });
});

describe('IndexedDBPersistence — failure paths', () => {
  it('rejects with a readable error when the database cannot be opened', async () => {
    // A request-shaped double at the IndexedDB boundary: the environment, not
    // the class under test. `error` is null here because that is what browsers
    // report for an aborted open.
    const factory = {
      open: () => {
        const request = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          result: undefined,
          error: null,
        } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.call(request, new Event('error')));
        return request;
      },
    } as unknown as IDBFactory;

    const persistence = new IndexedDBPersistence(factory);

    await expect(persistence.init()).rejects.toThrow(/Request failed: unknown error/);
    expect(persistence.isInitialized()).toBe(false);
  });

  it('propagates a failed write request as a readable error', async () => {
    // The write path was uncovered: every test opened a real database and wrote
    // successfully, so the rejection branch of `promisifyRequest` never ran.
    const requestFake = (error: DOMException | null): IDBRequest<IDBValidKey> => {
      const request = {
        onsuccess: null as unknown as ((ev: Event) => void) | null,
        onerror: null as unknown as ((ev: Event) => void) | null,
        result: undefined as unknown as IDBValidKey,
        error,
      };
      queueMicrotask(() => request.onerror?.(new Event('error')));
      return request as unknown as IDBRequest<IDBValidKey>;
    };

    const fakeDb = {
      transaction: () => ({
        objectStore: () => ({
          put: () => requestFake(new DOMException('Quota exceeded', 'QuotaExceededError')),
        }),
      }),
    };
    const factory = {
      open: () => {
        const request = {
          onsuccess: null as unknown as ((ev: Event) => void) | null,
          onerror: null as unknown as ((ev: Event) => void) | null,
          onupgradeneeded: null as unknown as ((ev: Event) => void) | null,
          result: fakeDb,
          error: null,
        };
        queueMicrotask(() => request.onsuccess?.(new Event('success')));
        return request as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const persistence = new IndexedDBPersistence(factory);
    await persistence.init();
    await expect(persistence.saveState(new Uint8Array([1]))).rejects.toThrow(
      /Request failed: Quota exceeded/,
    );
  });

  it('propagates a failed read request with a fallback message when error is null', async () => {
    const requestFake = (): IDBRequest<unknown> => {
      const request = {
        onsuccess: null as unknown as ((ev: Event) => void) | null,
        onerror: null as unknown as ((ev: Event) => void) | null,
        result: null,
        error: null,
      };
      queueMicrotask(() => request.onerror?.(new Event('error')));
      return request as unknown as IDBRequest<unknown>;
    };
    const fakeDb = {
      transaction: () => ({
        objectStore: () => ({ get: () => requestFake() }),
      }),
    };
    const factory = {
      open: () => {
        const request = {
          onsuccess: null as unknown as ((ev: Event) => void) | null,
          onerror: null as unknown as ((ev: Event) => void) | null,
          onupgradeneeded: null as unknown as ((ev: Event) => void) | null,
          result: fakeDb,
          error: null,
        };
        queueMicrotask(() => request.onsuccess?.(new Event('success')));
        return request as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const persistence = new IndexedDBPersistence(factory);
    await persistence.init();
    await expect(persistence.loadState()).rejects.toThrow(/Request failed: unknown error/);
  });
});

describe('IndexedDBPersistence — commit semantics and stored shape', () => {
  function openWith(createTransaction: () => unknown): IDBFactory {
    const fakeDb = {
      transaction: () => createTransaction(),
    };
    return {
      open: () => {
        const request = {
          onsuccess: null as unknown as ((ev: Event) => void) | null,
          onerror: null as unknown as ((ev: Event) => void) | null,
          onupgradeneeded: null as unknown as ((ev: Event) => void) | null,
          result: fakeDb,
          error: null,
        };
        queueMicrotask(() => request.onsuccess?.(new Event('success')));
        return request as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;
  }

  it('resolves saveState only after the transaction commits', async () => {
    const events: string[] = [];
    const tx = {
      error: null as DOMException | null,
      oncomplete: null as unknown as (() => void) | null,
      onerror: null as unknown as (() => void) | null,
      onabort: null as unknown as (() => void) | null,
      objectStore: () => ({
        put: () => {
          const request = {
            onsuccess: null as unknown as (() => void) | null,
            onerror: null as unknown as (() => void) | null,
            error: null as DOMException | null,
          };
          queueMicrotask(() => request.onsuccess?.());
          return request;
        },
      }),
    };
    const persistence = new IndexedDBPersistence(openWith(() => tx));
    await persistence.init();

    const saving = persistence.saveState(new Uint8Array([1])).then(() => events.push('resolved'));
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([]);

    tx.oncomplete?.();
    await saving;
    expect(events).toEqual(['resolved']);

    // A later event cannot settle an already-finished save a second time.
    tx.onerror?.();
    tx.onabort?.();
  });

  it('rejects saveState when the transaction aborts after the request succeeds', async () => {
    const tx = {
      error: new DOMException('Quota exceeded', 'QuotaExceededError') as DOMException | null,
      oncomplete: null as unknown as (() => void) | null,
      onerror: null as unknown as (() => void) | null,
      onabort: null as unknown as (() => void) | null,
      objectStore: () => ({
        put: () => {
          const request = {
            onsuccess: null as unknown as (() => void) | null,
            onerror: null as unknown as (() => void) | null,
            error: null as DOMException | null,
          };
          queueMicrotask(() => request.onsuccess?.());
          return request;
        },
      }),
    };
    const persistence = new IndexedDBPersistence(openWith(() => tx));
    await persistence.init();

    const saving = persistence.saveState(new Uint8Array([1]));
    queueMicrotask(() => tx.onabort?.());
    await expect(saving).rejects.toThrow(/Transaction aborted: Quota exceeded/);
  });

  it('reports a missing abort reason instead of rejecting with undefined', async () => {
    const tx = {
      error: null as DOMException | null,
      oncomplete: null as unknown as (() => void) | null,
      onerror: null as unknown as (() => void) | null,
      onabort: null as unknown as (() => void) | null,
      objectStore: () => ({
        put: () => ({
          onsuccess: null as unknown as (() => void) | null,
          onerror: null as unknown as (() => void) | null,
          error: null as DOMException | null,
        }),
      }),
    };
    const persistence = new IndexedDBPersistence(openWith(() => tx));
    await persistence.init();

    const saving = persistence.saveState(new Uint8Array([1]));
    queueMicrotask(() => tx.onabort?.());
    await expect(saving).rejects.toThrow(/Transaction aborted: unknown error/);
  });

  it('rejects saveState when the transaction itself errors', async () => {
    const tx = {
      error: new DOMException('Disk full', 'QuotaExceededError') as DOMException | null,
      oncomplete: null as unknown as (() => void) | null,
      onerror: null as unknown as (() => void) | null,
      onabort: null as unknown as (() => void) | null,
      objectStore: () => ({
        put: () => ({
          onsuccess: null as unknown as (() => void) | null,
          onerror: null as unknown as (() => void) | null,
          error: null as DOMException | null,
        }),
      }),
    };
    const persistence = new IndexedDBPersistence(openWith(() => tx));
    await persistence.init();

    const saving = persistence.saveState(new Uint8Array([1]));
    queueMicrotask(() => tx.onerror?.());
    await expect(saving).rejects.toThrow(/Transaction failed: Disk full/);
  });

  it('rejects loadState when the stored value is not a Uint8Array', async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('log-parser-persistence', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('snapshots');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('open failed'));
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['snapshots'], 'readwrite');
      tx.objectStore('snapshots').put('not-bytes', 'drain-snapshot');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new Error('put failed'));
    });
    db.close();

    const persistence = new IndexedDBPersistence();
    await persistence.init();
    await expect(persistence.loadState()).rejects.toThrow(/not a Uint8Array \(received string\)/);
  });

  it('returns null when the store answers with null', async () => {
    const tx = {
      objectStore: () => ({
        get: () => {
          const request = {
            onsuccess: null as unknown as (() => void) | null,
            onerror: null as unknown as (() => void) | null,
            result: null,
            error: null,
          };
          queueMicrotask(() => request.onsuccess?.());
          return request;
        },
      }),
    };
    const persistence = new IndexedDBPersistence(openWith(() => tx));
    await persistence.init();
    await expect(persistence.loadState()).resolves.toBeNull();
  });
});
