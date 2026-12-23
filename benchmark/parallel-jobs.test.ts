import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { PARALLEL_JOBS, parseArgs, runJob, runPool, selectJobs } from './parallel-jobs.js';

describe('parallel deterministic jobs', () => {
  it('keeps unique names, existing scripts and benchmark/results artefacts', () => {
    const names = PARALLEL_JOBS.map((job) => job.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'ceiling',
        'span-collapse',
        'annotation-conventions',
        'event-evidence',
        'literal-variance',
        'self-consistency',
        'token-ceiling',
        'reachability',
        'annotation-claims',
        'pa-diagnosis',
        'rare-group',
      ]),
    );
    for (const job of PARALLEL_JOBS) {
      expect(existsSync(job.script), job.script).toBe(true);
      const outputs = job.args.filter((arg) => arg.startsWith('benchmark/results/'));
      expect(outputs.length, `${job.name} writes an artefact`).toBeGreaterThanOrEqual(2);
      for (const path of outputs) {
        expect(path.endsWith('.json') || path.endsWith('.md'), path).toBe(true);
      }
    }
  });

  it('selects a subset in manifest order and refuses unknown names', () => {
    const selected = selectJobs(PARALLEL_JOBS, ['rare-group', 'ceiling']);
    expect(selected.map((job) => job.name)).toEqual(['ceiling', 'rare-group']);
    expect(() => selectJobs(PARALLEL_JOBS, ['does-not-exist'])).toThrow(/unknown/);
  });

  it('parses arguments and refuses invalid worker counts', () => {
    const defaults = parseArgs([]);
    expect(defaults.datasets).toBe('all');
    expect(defaults.workers).toBe(Math.min(availableParallelism(), 4));
    expect(defaults.only).toEqual([]);

    const explicit = parseArgs(['--datasets', 'HDFS', '--workers', '2', '--only', 'ceiling']);
    expect(explicit).toEqual({ datasets: 'HDFS', workers: 2, only: ['ceiling'] });
    expect(() => parseArgs(['--workers', '0'])).toThrow(/positive integer/);
    expect(() => parseArgs(['--workers', 'many'])).toThrow(/positive integer/);
  });

  it('runs at most `limit` workers and reports failures in manifest order', async () => {
    let active = 0;
    let peak = 0;
    const failures = await runPool([0, 1, 2, 3, 4], 2, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5 + (item % 2) * 5));
      active -= 1;
      if (item === 1 || item === 3) throw new Error(`boom-${item}`);
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(active).toBe(0);
    expect(failures.map((failure) => (failure.error as Error).message)).toEqual([
      'boom-1',
      'boom-3',
    ]);
  });

  it('spawns a real child and surfaces a non-zero exit code', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'parallel-job-'));
    try {
      const ok = join(dir, 'ok.ts');
      await writeFile(ok, 'console.log(process.argv.slice(2).join(" "));\n', 'utf8');
      await runJob({ name: 'ok', script: ok, args: ['--hello'] }, dir, 'HDFS');

      const bad = join(dir, 'bad.ts');
      await writeFile(bad, 'process.exit(3);\n', 'utf8');
      await expect(runJob({ name: 'bad', script: bad, args: [] }, dir, 'HDFS')).rejects.toThrow(
        /bad.*code 3|code 3/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
