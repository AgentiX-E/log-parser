/**
 * Independent zero-token benchmark stage — run every ablation and diagnostic
 * concurrently instead of one workflow step at a time.
 *
 * The deterministic job in `sota-benchmark.yml` grew a list of independent
 * commands: each one re-loads the sixteen corpora, runs the engine, and writes
 * its own JSON/Markdown artefact. Sequentially they cost about thirteen minutes
 * on a four-core runner while leaving three cores idle. None of them reads
 * another's output — the gates that do read artefacts (`verify:numbers`,
 * `verify:diagnostics`, `verify:ceiling`, …) stay in the workflow after this
 * stage, so scheduling the producers together changes wall-clock time and
 * nothing about what is measured.
 *
 * Usage:
 *   npx tsx benchmark/parallel-jobs.ts
 *   npx tsx benchmark/parallel-jobs.ts --datasets HDFS --only ceiling,span-collapse
 *   npx tsx benchmark/parallel-jobs.ts --workers 2
 *
 * Flags:
 *   --datasets all|A,B   dataset selector handed to every job (default: all)
 *   --workers n          concurrent child processes (default: min(cores, 4))
 *   --only a,b           run only the named jobs, in manifest order
 *
 * Exit status is non-zero when any job fails; every failure is reported in
 * manifest order with the tail of its output.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ParallelJob {
  readonly name: string;
  /** Script path relative to the repository root. */
  readonly script: string;
  /** Arguments after the shared `--datasets <selector>` prefix. */
  readonly args: readonly string[];
}

export interface ParallelJobArgs {
  readonly datasets: string;
  readonly workers: number;
  readonly only: readonly string[];
}

/** One `loghub-benchmark.ts` ablation run writing its own artefact pair. */
function benchmarkRun(name: string, systems: string): ParallelJob {
  return {
    name,
    script: 'benchmark/loghub-benchmark.ts',
    args: [
      '--systems',
      systems,
      '--out',
      `benchmark/results/${name}.json`,
      '--md',
      `benchmark/results/${name}.md`,
    ],
  };
}

/**
 * The independent jobs the deterministic CI job used to run one step at a
 * time. Adding an entry here is the whole change needed to schedule a new
 * zero-token probe; the workflow only invokes this list.
 */
export const PARALLEL_JOBS: readonly ParallelJob[] = [
  benchmarkRun('ceiling', 'engine,engine+oracle,engine+oracle+narrowing'),
  benchmarkRun('span-collapse', 'engine,engine-no-collapse'),
  benchmarkRun(
    'annotation-conventions',
    'engine,engine-no-closer-absorption,engine-no-value-namespaces,engine-no-objc-selector,engine-no-qualifier',
  ),
  benchmarkRun('alpha-date', 'engine,engine-no-alpha-date'),
  benchmarkRun(
    'event-evidence',
    'engine,engine-strict-minority,engine-strict-outlier,engine-no-digit-vocabulary,engine-no-keyed-bracket-frame',
  ),
  benchmarkRun('measured-units', 'engine,engine-no-units'),
  benchmarkRun('sibling-vocabulary', 'engine,engine-no-siblings'),
  benchmarkRun('witness-frame', 'engine,engine-no-witness,engine-no-bracket-frame'),
  benchmarkRun('word-vocabulary', 'engine,engine-no-word-vocabulary'),
  benchmarkRun('value-run', 'engine,engine-no-value-run'),
  benchmarkRun('literal-variance', 'engine,engine+literal-variance'),
  {
    name: 'self-consistency',
    script: 'benchmark/self-consistency.ts',
    args: [
      '--max-failures',
      '0',
      '--md',
      'benchmark/results/self-consistency.md',
      '--json',
      'benchmark/results/self-consistency.json',
    ],
  },
  {
    name: 'token-ceiling',
    script: 'benchmark/token-ceiling.ts',
    args: [
      '--json',
      'benchmark/results/token-ceiling.json',
      '--md',
      'benchmark/results/token-ceiling.md',
    ],
  },
  {
    name: 'reachability',
    script: 'benchmark/reachability.ts',
    args: [
      '--json',
      'benchmark/results/reachability.json',
      '--md',
      'benchmark/results/reachability.md',
    ],
  },
  {
    name: 'annotation-claims',
    script: 'benchmark/annotation-claims.ts',
    args: [
      '--strict',
      '--json',
      'benchmark/results/annotation-claims.json',
      '--md',
      'benchmark/results/annotation-claims.md',
    ],
  },
  {
    name: 'pa-diagnosis',
    script: 'benchmark/pa-diagnosis.ts',
    args: [
      '--top',
      '6',
      '--json',
      'benchmark/results/pa-diagnosis.json',
      '--md',
      'benchmark/results/pa-diagnosis.md',
    ],
  },
  {
    name: 'rare-group',
    script: 'benchmark/rare-group.ts',
    args: [
      '--systems',
      'engine',
      '--json',
      'benchmark/results/rare-group.json',
      '--md',
      'benchmark/results/rare-group.md',
    ],
  },
];

export function defaultWorkers(): number {
  return Math.min(availableParallelism(), 4);
}

export function parseArgs(argv: readonly string[]): ParallelJobArgs {
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const workersText = get('--workers');
  const workers = workersText === undefined ? defaultWorkers() : Number(workersText);
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`--workers must be a positive integer, got "${workersText}"`);
  }
  const datasets = get('--datasets') ?? 'all';
  if (datasets.trim() === '') throw new Error('--datasets must not be empty');
  const onlyRaw = get('--only');
  return {
    datasets,
    workers,
    only: (onlyRaw ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== ''),
  };
}

/** Subset selected by `--only`, kept in manifest order; unknown names fail. */
export function selectJobs(jobs: readonly ParallelJob[], only: readonly string[]): ParallelJob[] {
  if (only.length === 0) return [...jobs];
  const wanted = new Set(only);
  for (const name of wanted) {
    if (!jobs.some((job) => job.name === name)) {
      throw new Error(`unknown parallel job in --only: ${name}`);
    }
  }
  return jobs.filter((job) => wanted.has(job.name));
}

export interface PoolFailure<T> {
  readonly item: T;
  readonly index: number;
  readonly error: unknown;
}

/**
 * Run `worker` over `items` with at most `limit` in flight.
 *
 * Every item is attempted even after a failure: an ablation failure and a
 * diagnostic failure on the same commit are both worth reading, and collecting
 * them in manifest order keeps the report deterministic while execution is
 * not. Results are ordered by the item's index, never by completion time.
 */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<PoolFailure<T>[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`worker limit must be a positive integer, got ${String(limit)}`);
  }
  const failures: PoolFailure<T>[] = [];
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index]!;
      try {
        await worker(item, index);
      } catch (error) {
        failures.push({ item, index, error });
      }
    }
  });
  await Promise.all(lanes);
  return failures.sort((a, b) => a.index - b.index);
}

function tail(text: string, limit = 4000): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : trimmed.slice(trimmed.length - limit);
}

/**
 * Execute one job as a real child process so its CPU work runs off this event
 * loop and its module state cannot leak into another job's measurement.
 */
export async function runJob(job: ParallelJob, cwd: string, datasets: string): Promise<void> {
  const script = resolve(cwd, job.script);
  // Resolve the TypeScript loader from this module so a child launched from any
  // working directory loads the repository's own tsx instead of searching the
  // child script's directory.
  const loader = createRequire(import.meta.url).resolve('tsx');
  const childArgs = ['--import', loader, script, '--datasets', datasets, ...job.args];
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(process.execPath, childArgs, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      const reason = code === null ? `signal ${signal ?? 'unknown'}` : `code ${code}`;
      const output = [stdout, stderr].filter((part) => part.trim() !== '').join('\n');
      reject(
        new Error(
          `job ${job.name} exited with ${reason}${output === '' ? '' : `\n${tail(output)}`}`,
        ),
      );
    });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const jobs = selectJobs(PARALLEL_JOBS, args.only);
  const cwd = process.cwd();
  const startedAt = Date.now();
  console.log(
    `parallel jobs: ${jobs.length} jobs, ${args.workers} worker(s), datasets ${args.datasets}`,
  );
  const failures = await runPool(jobs, args.workers, async (job) => {
    const jobStartedAt = Date.now();
    await runJob(job, cwd, args.datasets);
    console.log(`  ✓ ${job.name} (${((Date.now() - jobStartedAt) / 1000).toFixed(1)}s)`);
  });
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`  ✗ ${failure.item.name}: ${String(failure.error)}`);
    }
    throw new Error(`${failures.length} of ${jobs.length} parallel job(s) failed`);
  }
  console.log(`parallel jobs: all ${jobs.length} succeeded in ${elapsed}s`);
}

// Importing this module (tests read the manifest and helpers) must not start a
// run: only the process whose entry script is this file executes `main`.
const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
