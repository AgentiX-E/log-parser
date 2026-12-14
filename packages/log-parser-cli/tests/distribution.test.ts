import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A CLI is only a CLI if `npx <package>` can find something to run.
 *
 * The package exported `createCLI()` and declared no `bin`, so the documented
 * command had no executable behind it: every test in `cli.test.ts` called the
 * factory directly and passed, while the command a user types could not start.
 * These assertions are about the distribution surface, which is the part no
 * unit test of the factory can see.
 */
const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
  bin?: Record<string, string>;
  scripts: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

describe('the CLI package is executable', () => {
  it('declares the command the documentation tells users to type', () => {
    expect(manifest.bin).toBeDefined();
    expect(manifest.bin!['log-parser']).toBe('./dist/bin.js');
  });

  it('ships an entry with a shebang, so the shell can run it', () => {
    const source = readFileSync(join(packageRoot, 'src', 'bin.ts'), 'utf8');
    expect(source.startsWith('#!/usr/bin/env node')).toBe(true);
  });

  it('builds the entry, not only the library export', () => {
    expect(manifest.scripts.build).toContain('src/bin.ts');
  });

  it('runs the program against process.argv', () => {
    const source = readFileSync(join(packageRoot, 'src', 'bin.ts'), 'utf8');
    expect(source).toContain('createCLI()');
    expect(source).toContain('parseAsync(process.argv)');
  });

  it('depends on commander instead of merely peering at it', () => {
    // A CLI's parser is a runtime dependency. Left as a peer, a strict installer
    // installs nothing and the command fails at its first import.
    expect(manifest.dependencies?.commander).toBeDefined();
    expect(manifest.peerDependencies?.commander).toBeUndefined();
  });
});
