/**
 * Persistence provider abstraction — the framework's OWN contract for storing
 * serialized pipeline state.
 *
 * Design principle (mirrors ILLMProvider / IEmbeddingProvider): core defines
 * the contract ONLY. Implementations are injected by the host application, so
 * core stays free of any concrete database, filesystem, or browser engine.
 *
 * The shape is deliberately structurally identical to drain-ts's
 * `PersistenceHandler` (`saveState`/`loadState` over `Uint8Array`, sync or async).
 * Consequences:
 *   - A host can hand an existing drain-ts handler straight to log-parser with
 *     no adapter and no added dependency.
 *   - Remote/async backends (Postgres, Redis, S3, a REST snapshot service) work
 *     because every method may return a Promise.
 *   - Embedded backends (IndexedDB, a local file, in-memory) work with sync.
 *
 * The contract carries `Uint8Array` (a Web standard) rather than `Buffer` so the
 * same provider compiles in Node, Deno, Bun, browsers and workers.
 *
 * @public
 */
export interface IPersistenceProvider {
  /**
   * Persist the serialized state bytes.
   *
   * Both synchronous and asynchronous implementations are accepted. When a
   * Promise is returned, `LogParserPipeline.persist()` awaits it.
   *
   * @param state - UTF-8 encoded serialized pipeline state.
   */
  saveState(state: Uint8Array): void | Promise<void>;

  /**
   * Load previously persisted state bytes.
   *
   * @returns The stored bytes, or `null` when the backend holds no state.
   */
  loadState(): Uint8Array | null | Promise<Uint8Array | null>;
}
