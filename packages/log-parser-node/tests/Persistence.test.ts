import { describe, it, expect, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePersistence, MemoryPersistence } from '../src/Persistence.js';
import type { IPersistenceProvider } from '@agentix-e/log-parser-core';

const ENCODER = new TextEncoder();
const dirs: string[] = [];

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'log-parser-persist-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('MemoryPersistence', () => {
  it('returns null before anything is saved', () => {
    const p = new MemoryPersistence();
    expect(p.loadState()).toBeNull();
  });

  it('round-trips bytes and reports a saved snapshot', () => {
    const p = new MemoryPersistence();
    const data = ENCODER.encode('{"version":"2.0.0"}');
    p.saveState(data);
    const loaded = p.loadState();
    expect(loaded).not.toBeNull();
    expect(new TextDecoder().decode(loaded!)).toBe('{"version":"2.0.0"}');
    expect(p.hasState()).toBe(true);
  });

  it('clear() removes the snapshot', () => {
    const p = new MemoryPersistence();
    p.saveState(ENCODER.encode('x'));
    p.clear();
    expect(p.loadState()).toBeNull();
    expect(p.hasState()).toBe(false);
  });
});

describe('FilePersistence', () => {
  it('creates parent directories and writes bytes to disk', () => {
    const dir = freshDir();
    const file = join(dir, 'nested', 'snapshot.json');
    const p = new FilePersistence(file);
    expect(existsSync(file)).toBe(false);

    p.saveState(ENCODER.encode('{"version":"2.0.0"}'));

    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('{"version":"2.0.0"}');
  });

  it('returns null when the snapshot file does not exist', () => {
    const dir = freshDir();
    const p = new FilePersistence(join(dir, 'missing.json'));
    expect(p.loadState()).toBeNull();
  });

  it('loads previously saved bytes from disk', () => {
    const dir = freshDir();
    const file = join(dir, 'snapshot.json');
    const p = new FilePersistence(file);
    p.saveState(ENCODER.encode('state-abc'));

    const loaded = p.loadState();
    expect(loaded).not.toBeNull();
    expect(new TextDecoder().decode(loaded!)).toBe('state-abc');
  });

  it('exposes the configured path', () => {
    const dir = freshDir();
    const file = join(dir, 'snapshot.json');
    expect(new FilePersistence(file).filePath).toBe(file);
  });

  it('satisfies the core IPersistenceProvider contract structurally', async () => {
    const provider: IPersistenceProvider = new FilePersistence(join(freshDir(), 's.json'));
    provider.saveState(ENCODER.encode('ok'));
    expect(new TextDecoder().decode((await provider.loadState())!)).toBe('ok');
  });
  it('replaces the snapshot atomically and leaves no temporary files behind', () => {
    const dir = freshDir();
    const file = join(dir, 'snapshot.json');
    const p = new FilePersistence(file);

    p.saveState(ENCODER.encode('first'));
    const firstInode = statSync(file).ino;

    p.saveState(ENCODER.encode('second'));
    expect(readFileSync(file, 'utf8')).toBe('second');
    expect(statSync(file).ino).not.toBe(firstInode);
    expect(readdirSync(dir)).toEqual(['snapshot.json']);
  });

  it('cleans up the temporary file when the replace fails', () => {
    const dir = freshDir();
    const target = join(dir, 'snapshot.json');
    mkdirSync(target);
    const p = new FilePersistence(target);

    expect(() => p.saveState(ENCODER.encode('bytes'))).toThrow();
    expect(readdirSync(dir)).toEqual(['snapshot.json']);
  });
});
