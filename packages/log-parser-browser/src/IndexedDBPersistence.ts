import type { IPersistenceProvider } from '@agentix-e/log-parser-core';

/** Name of the IndexedDB database used for persistence. */
const DB_NAME = 'log-parser-persistence';
/** Object store name within the database. */
const STORE_NAME = 'snapshots';
/** Key used to store/retrieve the snapshot. */
const STATE_KEY = 'drain-snapshot';

/**
 * Message for a failed request.
 *
 * Browsers leave `error` null for an aborted request, so the fallback is part of
 * the contract rather than a belt-and-braces default. Kept in one place because
 * opening and reading both need it.
 */
function requestErrorMessage(source: { readonly error: DOMException | null }): string {
  return source.error?.message ?? 'unknown error';
}

/** Wraps an IDBRequest into a Promise, rejecting on error. */
function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(`Request failed: ${requestErrorMessage(request)}`));
  });
}

/**
 * IndexedDB-based persistence provider implementing the core IPersistenceProvider contract.
 * Stores serialized pipeline state in the browser's IndexedDB for offline-capable log parsing.
 *
 * The core contract is structurally identical to drain-ts's PersistenceHandler,
 * so this same class can also be handed directly to a drain-ts TemplateMiner.
 */
export class IndexedDBPersistence implements IPersistenceProvider {
  #db: IDBDatabase | null = null;
  #initialized = false;

  /**
   * @param factory - IndexedDB implementation. Defaults to the global, and is
   *   injectable so the failure paths can be exercised without a real browser.
   */
  constructor(private readonly factory: IDBFactory = indexedDB) {}

  /**
   * Returns true if the database has been successfully initialized.
   */
  isInitialized(): boolean {
    const result = this.#db !== null && this.#initialized;
    return result;
  }

  /**
   * Opens (or creates) the IndexedDB database and object store.
   * Must be called before saveState() or loadState().
   */
  async init(): Promise<void> {
    if (this.#initialized) {
      return;
    }
    this.#db = await this.#openDB();
    this.#initialized = true;
  }

  #openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = this.factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        // The schema version is fixed at 1, so `onupgradeneeded` only fires when
        // the database is being created and the store cannot exist yet.
        request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error(`Request failed: ${requestErrorMessage(request)}`));
    });
  }

  /**
   * Saves the serialized snapshot state to IndexedDB.
   * Throws if init() has not been called.
   *
   * Resolves only once the transaction has committed: a request's `success`
   * event fires before the transaction finishes, so awaiting the request alone
   * would report a durable save that a later abort (quota, disk) had rolled
   * back.
   */
  async saveState(state: Uint8Array): Promise<void> {
    if (!this.#initialized) {
      throw new Error('IndexedDBPersistence is not initialized. Call init() first.');
    }
    const db = this.#db!;
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const request = transaction.objectStore(STORE_NAME).put(state, STATE_KEY);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (failure: Error | null): void => {
        if (settled) return;
        settled = true;
        if (failure) reject(failure);
        else resolve();
      };
      transaction.oncomplete = () => settle(null);
      transaction.onabort = () =>
        settle(new Error(`Transaction aborted: ${requestErrorMessage(transaction)}`));
      transaction.onerror = () =>
        settle(new Error(`Transaction failed: ${requestErrorMessage(transaction)}`));
      request.onerror = () => settle(new Error(`Request failed: ${requestErrorMessage(request)}`));
    });
  }

  /**
   * Loads the previously persisted snapshot state from IndexedDB.
   * Returns null if no state exists or if init() has not been called.
   */
  async loadState(): Promise<Uint8Array | null> {
    if (!this.#initialized) {
      return null;
    }
    const db = this.#db!;
    const request = db.transaction([STORE_NAME], 'readonly').objectStore(STORE_NAME).get(STATE_KEY);
    const result = await promisifyRequest(request);
    if (result === null || result === undefined) {
      return null;
    }
    // The store is a plain key/value store, so a foreign writer can leave a
    // value of another type under this key. Returning it cast would break the
    // contract at the pipeline's deserializer; refuse it with a readable error.
    // A tag check rather than `instanceof` because structured clone can hand
    // back a typed array from another realm (iframe, worker, jsdom).
    if (Object.prototype.toString.call(result) !== '[object Uint8Array]') {
      throw new TypeError(`Stored snapshot is not a Uint8Array (received ${typeof result}).`);
    }
    return result as Uint8Array;
  }
}
