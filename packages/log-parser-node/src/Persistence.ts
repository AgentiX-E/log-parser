import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IPersistenceProvider } from '@agentix-e/log-parser-core';

/**
 * In-memory persistence provider.
 *
 * Zero dependency, synchronous, cross-runtime safe. Intended for tests,
 * transient sessions, and as a reference implementation of the core
 * `IPersistenceProvider` contract.
 */
export class MemoryPersistence implements IPersistenceProvider {
  #bytes: Uint8Array | null = null;

  saveState(state: Uint8Array): void {
    this.#bytes = state;
  }

  loadState(): Uint8Array | null {
    return this.#bytes;
  }

  /** True when a snapshot is currently held. */
  hasState(): boolean {
    return this.#bytes !== null;
  }

  /** Drop the held snapshot. */
  clear(): void {
    this.#bytes = null;
  }
}

/**
 * Filesystem persistence provider using only `node:fs` and `node:path`.
 *
 * Stores the serialized pipeline state as raw bytes at a configured path.
 * Parent directories are created on first save. Missing files load as `null`
 * (a fresh pipeline), never throwing — a restarted service with no snapshot
 * is the normal cold-start path, not an error.
 */
export class FilePersistence implements IPersistenceProvider {
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  saveState(state: Uint8Array): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    // Write beside the target and rename into place: rename is atomic on the
    // same filesystem, so a crash or a failed write never leaves a truncated
    // snapshot where a reader expects a complete one.
    const tempPath = path.join(
      dir,
      `.${path.basename(this.filePath)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      fs.writeFileSync(tempPath, state);
      fs.renameSync(tempPath, this.filePath);
    } catch (error) {
      fs.rmSync(tempPath, { force: true });
      throw error;
    }
  }

  loadState(): Uint8Array | null {
    if (!fs.existsSync(this.filePath)) {
      return null;
    }
    return fs.readFileSync(this.filePath);
  }
}
