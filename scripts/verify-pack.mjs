#!/usr/bin/env node
/**
 * What a user installs is the tarball, not the working tree.
 *
 * Every test in this repository runs against `src`, through a resolver that maps
 * workspace names to source directories. A package can therefore be green while
 * the thing npm would publish is unusable: `files` can omit a file the docs
 * reference, `exports` can point at a path the build does not emit, a runtime
 * import can be declared as a dev dependency, a `CHANGELOG.md` can be listed and
 * never written, or a `bin` can point at a script that is not in the tarball.
 * None of those are visible from `src`.
 *
 * So this script packs every published package, unpacks it, and checks the
 * tarball against its own manifest:
 *
 *   1. every `files` entry that exists in the package is in the tarball;
 *   2. every `main`/`module`/`types`/`exports` target exists;
 *   3. every `bin` target exists and starts with a shebang;
 *   4. every bare import in the packed JavaScript is a declared dependency;
 *   5. the packages load — and the CLI runs — from a scratch `node_modules`
 *      assembled only from the tarballs.
 *
 * Step 5 is the one that would have caught the missing `bin`: the tests called
 * `createCLI()`, which is a different object from a package you can start.
 *
 * External dependencies are linked from the workspace instead of being fetched:
 * installing them from the registry is npm's job, and this check is about what
 * the package itself ships. Run it after `pnpm build`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const PACKAGES = [
  'log-parser-core',
  'log-parser-node',
  'log-parser-cli',
  'log-parser-llm',
  'log-parser-browser',
  'log-parser-webllm',
  'log-parser-server',
];

/** One export each package must expose, so "it loaded" is not "it exported something". */
const REQUIRED_EXPORT = {
  'log-parser-core': 'LogParserPipeline',
  'log-parser-node': 'NodeStreamAdapter',
  'log-parser-cli': 'createCLI',
  'log-parser-llm': 'OpenAICompatibleProvider',
  'log-parser-browser': 'BrowserFileAdapter',
  'log-parser-webllm': 'WebLLMProvider',
  'log-parser-server': 'createServer',
};

/**
 * Runtime imports that are deliberately undeclared, and why.
 *
 * `nodejieba` is an optional native segmenter: `ChineseTokenizer` probes it and
 * degrades to a pure-JavaScript tokenizer when it is absent, so declaring it
 * would make every install resolve a native build chain (node-pre-gyp, tar,
 * glob@7) that most users must not have. The load check below still catches the
 * case that matters — a hard dependency imported at module scope fails to load
 * — so this exception is about the static rule only. One entry, one reason.
 */
const GUARDED_OPTIONAL = new Map([
  ['nodejieba', 'optional native segmenter, probed and degraded to JavaScript'],
]);

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'log-parser-pack-'));

/** Every file below `dir`, as paths relative to it. */
function walk(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), relative));
    else out.push(relative);
  }
  return out;
}

/** The bare package names an import specifier refers to. */
function bareName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Every bare specifier a built file imports, and the file that imports it.
 *
 * Anchored on statement position rather than on the word `from`, because a
 * bundle also contains prose: a message such as `count by user 'x'` is not an
 * import, and a check that cannot tell the difference reports defects that do
 * not exist.
 */
function bareImports(dir) {
  const found = [];
  const esm = /^import\s[\s\S]{0,600}?from\s*['"]([^'"]+)['"]/gm;
  const call = /\b(?:__require|require|import)\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const file of walk(dir).filter((name) => /\.[cm]?js$/.test(name))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const pattern of [esm, call]) {
      for (const match of source.matchAll(pattern)) {
        const specifier = match[1];
        if (specifier.startsWith('.') || specifier.startsWith('/')) continue;
        if (specifier.startsWith('node:')) continue;
        if (builtinModules.includes(specifier)) continue;
        found.push({ specifier, file });
      }
    }
  }
  return found;
}

/** Strings in an `exports` map, flattened. */
function exportTargets(value) {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(exportTargets);
  return [];
}

const packedRoots = new Map();

for (const name of PACKAGES) {
  const dir = path.join(root, 'packages', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const outDir = path.join(scratch, 'packs', name);

  fs.mkdirSync(outDir, { recursive: true });
  execFileSync('pnpm', ['pack', '--pack-destination', outDir], { cwd: dir, stdio: 'pipe' });

  const tarball = fs.readdirSync(outDir).find((file) => file.endsWith('.tgz'));
  check(Boolean(tarball), `${name}: pnpm pack produced no tarball`);
  if (!tarball) continue;

  const unpacked = path.join(scratch, 'unpacked', name);
  fs.mkdirSync(unpacked, { recursive: true });
  execFileSync('tar', ['-xzf', path.join(outDir, tarball), '-C', unpacked], { stdio: 'pipe' });

  const packedDir = path.join(unpacked, 'package');
  const packedFiles = new Set(walk(packedDir));
  const packedManifest = JSON.parse(fs.readFileSync(path.join(packedDir, 'package.json'), 'utf8'));
  packedRoots.set(manifest.name, packedDir);

  check(packedManifest.name === manifest.name, `${name}: packed name is ${packedManifest.name}`);
  check(
    packedManifest.version === manifest.version,
    `${name}: packed version is ${packedManifest.version}`,
  );

  // The READMEs promise Node 22+, so the manifest must say so: without an
  // `engines` field npm installs the package on a runtime it cannot execute.
  const rootManifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  check(
    packedManifest.engines?.node === rootManifest.engines?.node,
    `${name}: engines.node is ${packedManifest.engines?.node ?? 'missing'}, root declares ${rootManifest.engines?.node}`,
  );

  // 1. A path the manifest promises and the package does not contain is a
  // claim npm silently drops: `files: ["CHANGELOG.md"]` shipped no changelog
  // for as long as the entry existed, and nothing failed.
  for (const entry of manifest.files ?? []) {
    const source = path.join(dir, entry);
    if (!fs.existsSync(source)) {
      failures.push(`${name}: files[] lists ${entry}, which does not exist in the package`);
      continue;
    }
    const wanted = entry.replace(/\/$/, '');
    const present = [...packedFiles].some(
      (file) => file === wanted || file.startsWith(`${wanted}/`),
    );
    check(present, `${name}: files[] lists ${entry}, which is not in the tarball`);
  }

  // 2. A target the resolver cannot reach is a broken import for every consumer.
  const targets = [
    manifest.main,
    manifest.module,
    manifest.types,
    ...exportTargets(manifest.exports),
  ].filter((value) => typeof value === 'string' && !value.includes('*'));
  for (const target of targets) {
    check(
      packedFiles.has(target.replace(/^\.\//, '')),
      `${name}: ${target} is declared and not in the tarball`,
    );
  }

  // 3. A `bin` that is missing or not executable is a command that cannot start.
  const bins =
    typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin ?? {});
  for (const bin of bins) {
    const relative = bin.replace(/^\.\//, '');
    check(packedFiles.has(relative), `${name}: bin points at ${bin}, which is not in the tarball`);
    const source = path.join(packedDir, relative);
    if (!fs.existsSync(source)) continue;
    const firstLine = fs.readFileSync(source, 'utf8').split('\n')[0];
    check(firstLine.startsWith('#!'), `${name}: bin ${bin} does not start with a shebang`);
  }

  // 4. A runtime import declared only as a dev dependency works in the monorepo
  // and fails on install. `commander` was a peerDependency of the CLI until the
  // day the CLI got a bin.
  const declared = new Set([
    ...Object.keys(packedManifest.dependencies ?? {}),
    ...Object.keys(packedManifest.peerDependencies ?? {}),
    ...Object.keys(packedManifest.optionalDependencies ?? {}),
  ]);
  for (const { specifier, file } of bareImports(packedDir)) {
    const base = bareName(specifier);
    if (declared.has(base) || GUARDED_OPTIONAL.has(base)) continue;
    failures.push(`${name}: ${file} imports ${specifier}, which is not declared`);
  }
}

// 5. Assemble the install: the tarballs for our packages, the workspace copies
// for everything they declare from outside. This is what npm would produce.
const installDir = path.join(scratch, 'install');
const modules = path.join(installDir, 'node_modules');
fs.mkdirSync(path.join(modules, '@agentix-e'), { recursive: true });

for (const [name, packedDir] of packedRoots) {
  fs.cpSync(packedDir, path.join(modules, name), { recursive: true });
}

for (const name of PACKAGES) {
  const dir = path.join(root, 'packages', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const external = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ].filter((dependency) => !packedRoots.has(dependency));
  // An optional peer is a feature the consumer may not want (`nodejieba` is a
  // native segmenter); npm installs it only when asked, so this install does too.
  const optionalPeers = new Set(
    Object.entries(manifest.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta?.optional === true)
      .map(([dependency]) => dependency),
  );

  for (const dependency of external) {
    const dest = path.join(modules, dependency);
    if (fs.existsSync(dest)) continue;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.symlinkSync(dependencyRoot(dependency, dir), dest, 'junction');
    } catch (error) {
      if (optionalPeers.has(dependency)) continue;
      failures.push(`${name}: cannot stand in for ${dependency} (${error.code ?? error.message})`);
    }
  }
}

/**
 * The directory a dependency is installed in, looked for where pnpm puts it.
 *
 * Not `require.resolve('dep/package.json')`: a package that does not export its
 * manifest (`commander`) refuses that, and one that exports only an `import`
 * condition refuses the `require` path too. The link is only a stand-in for
 * npm's install, so the highest-fidelity answer that cannot throw is the tree.
 */
function dependencyRoot(dependency, from) {
  const candidates = [
    path.join(from, 'node_modules', dependency),
    path.join(root, 'node_modules', dependency),
    path.join(root, 'node_modules', '.pnpm', 'node_modules', dependency),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
  }
  throw new Error(`cannot find ${dependency}`);
}

/** Load a packed package exactly the way a consumer's process would. */
function load(specifier, required) {
  const script = `
    const namespace = await import(${JSON.stringify(specifier)});
    if (!(${JSON.stringify(required)} in namespace)) {
      throw new Error('missing export ' + ${JSON.stringify(required)});
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: installDir,
    stdio: 'pipe',
  });
}

for (const name of PACKAGES) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'packages', name, 'package.json'), 'utf8'),
  );
  const required = REQUIRED_EXPORT[name];
  try {
    load(manifest.name, required);
  } catch (error) {
    failures.push(`${name}: the packed package does not load (${error.message.split('\n')[0]})`);
  }

  // The CommonJS entry, where the package has one: `require` reaches `main` and
  // never `exports.import`, and a build that emits only ESM passes every test.
  if (manifest.main) {
    try {
      execFileSync(process.execPath, ['-e', `require(${JSON.stringify(manifest.name)})`], {
        cwd: installDir,
        stdio: 'pipe',
      });
    } catch (error) {
      failures.push(`${name}: the CommonJS entry does not load (${error.message.split('\n')[0]})`);
    }
  }
}

// The CLI is the one package whose contract is a command line, so it is run.
const cliManifest = JSON.parse(
  fs.readFileSync(path.join(root, 'packages', 'log-parser-cli', 'package.json'), 'utf8'),
);
const binRelative = String(cliManifest.bin['log-parser']).replace(/^\.\//, '');
const binPath = path.join(modules, cliManifest.name, binRelative);

try {
  const help = execFileSync(process.execPath, [binPath, '--help'], {
    cwd: installDir,
    encoding: 'utf8',
  });
  check(help.includes('parse'), 'cli: --help does not list the parse command');
  check(help.includes('stats'), 'cli: --help does not list the stats command');

  const sample = path.join(scratch, 'sample.log');
  fs.writeFileSync(
    sample,
    ['2024-01-01 00:00:01 INFO  GET /health 200', '2024-01-01 00:00:02 ERROR GET /users 500'].join(
      '\n',
    ),
  );
  const parsed = execFileSync(process.execPath, [binPath, 'parse', '-i', sample], {
    cwd: installDir,
    encoding: 'utf8',
  });
  check(parsed.trim().length > 0, 'cli: parse produced no output for a two-line file');
} catch (error) {
  failures.push(`cli: the packed command does not run (${String(error.message).split('\n')[0]})`);
}

fs.rmSync(scratch, { recursive: true, force: true });

if (failures.length > 0) {
  console.error(`pack verification failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}

console.log(`pack verification passed for ${PACKAGES.length} packages`);
