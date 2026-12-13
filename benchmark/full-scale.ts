/**
 * Full-scale run: does the engine hold together over millions of lines?
 *
 * Every published number in this project is measured on 2,000-line slices, because
 * that is the scale the literature reports. The slices are a *sample* of a larger
 * log, and a sample can hide the failure that only appears at scale: a template
 * that grows a literal per line, a cluster that stops merging once the vocabulary
 * is large, a memory that answers `null` only after ten million lines. None of the
 * 32,000 scored lines can show any of that.
 *
 * So this tool does not score accuracy — the full corpora have no line-level oracle
 * available in this environment, and inventing one would be the one thing a
 * benchmark must not do. It measures the three properties that need no oracle:
 *
 *   self-consistency  every line is admitted by the template the memory holds for it
 *   unmatched         no line is left without a template at all
 *   throughput        lines per second, and the memory it took to get there
 *
 * Input is the raw Loghub full dataset (`data/<system>.txt`, one message per line),
 * not the `Content` column: there is no structured CSV at this scale here, so the
 * engine is fed exactly what a user would feed it, timestamps and all. That is a
 * *different* corpus from the 2k slices, and its numbers are reported as such —
 * they say something about behaviour at scale, not about accuracy on the leaderboard.
 *
 * Usage:
 *   npx tsx benchmark/full-scale.ts --datasets all --dir .cache/full \
 *     --json benchmark/results/full-scale.json --md benchmark/results/full-scale.md
 */

import { createReadStream } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

import { DrainDataPlane, LogParserPipeline } from '@agentix-e/log-parser-core';
import { admitLine } from './consistency.js';
import { drainConfigFor } from './systems.js';

/** The full datasets this environment can fetch, by corpus name. */
const CORPUS_FILES: readonly { readonly name: string; readonly file: string }[] = [
  { name: 'HDFS', file: 'hdfs.txt' },
  { name: 'Hadoop', file: 'hadoop.txt' },
  { name: 'Spark', file: 'spark.txt' },
  { name: 'OpenStack', file: 'openstack.txt' },
  { name: 'BGL', file: 'bgl.txt' },
  { name: 'HPC', file: 'hpc.txt' },
  { name: 'Thunderbird', file: 'thunderbird.txt' },
  { name: 'Linux', file: 'linux.txt' },
  { name: 'Mac', file: 'mac.txt' },
  { name: 'Apache', file: 'apache.txt' },
  { name: 'OpenSSH', file: 'openssh.txt' },
  { name: 'HealthApp', file: 'healthapp.txt' },
  { name: 'Proxifier', file: 'proxifier.txt' },
];

/** One corpus's verdict. */
interface CorpusVerdict {
  readonly dataset: string;
  readonly lines: number;
  readonly blankLines: number;
  readonly batches: number;
  /** Distinct templates the batches returned. */
  readonly templates: number;
  /** Lines the memory has no template for. */
  readonly unmatched: number;
  /** Lines whose own template refuses them. */
  readonly denied: number;
  /** First few denied pairs, for a reader who needs to see one. */
  readonly samples: readonly { readonly line: string; readonly template: string }[];
  readonly elapsedMs: number;
  readonly linesPerSecond: number;
  readonly peakRssMb: number;
}

/** Parse the flags this tool understands. */
function flag(name: string, fallback?: string): string | undefined {
  const argv = process.argv.slice(2);
  const withEquals = argv.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals) return withEquals.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : fallback;
}

/** Resolve `--datasets` against the registry. */
function select(selector: string): { readonly name: string; readonly file: string }[] {
  if (selector === 'all') return [...CORPUS_FILES];
  const wanted = selector
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0);
  const selected = CORPUS_FILES.filter((corpus) => wanted.includes(corpus.name.toLowerCase()));
  const unknown = wanted.filter(
    (name) => !CORPUS_FILES.some((corpus) => corpus.name.toLowerCase() === name),
  );
  if (unknown.length > 0) throw new Error(`unknown dataset(s): ${unknown.join(', ')}`);
  return selected;
}

/** Stream a file's lines, one at a time, without ever holding the file. */
async function* readLines(path: string): AsyncGenerator<string> {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of reader) yield line;
}

/** Run one corpus and report what the engine did with it. */
async function runCorpus(
  name: string,
  path: string,
  chunkSize: number,
  limit: number,
): Promise<CorpusVerdict> {
  const started = performance.now();
  const pipeline = new LogParserPipeline({ drain: drainConfigFor(name) });
  const plane = new DrainDataPlane(drainConfigFor(name));

  let lines = 0;
  let blankLines = 0;
  let batches = 0;
  let peakRss = 0;
  const templates = new Set<string>();
  let buffer: string[] = [];

  const flush = (): void => {
    if (buffer.length === 0) return;
    for (const result of pipeline.parseBatch(buffer)) {
      templates.add(result.abstractTemplate ?? result.template);
    }
    batches++;
    buffer = [];
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  };

  for await (const raw of readLines(path)) {
    const line = raw.trimEnd();
    if (line.length === 0) {
      blankLines++;
      continue;
    }
    if (limit > 0 && lines >= limit) break;
    buffer.push(line);
    lines++;
    if (buffer.length >= chunkSize) flush();
  }
  flush();

  // A second pass, because the question is about the memory's *final* answer: a line
  // returned by batch 3 may belong to a cluster that batch 9 rewrote, and the template
  // a reader will get tomorrow is the rewritten one.
  let unmatched = 0;
  let denied = 0;
  const samples: { line: string; template: string }[] = [];
  let seen = 0;
  for await (const raw of readLines(path)) {
    const line = raw.trimEnd();
    if (line.length === 0) continue;
    if (limit > 0 && seen >= limit) break;
    seen++;
    const verdict = admitLine(pipeline, plane, line);
    if (verdict.kind === 'admitted') continue;
    if (verdict.kind === 'unmatched') {
      unmatched++;
      continue;
    }
    denied++;
    if (samples.length < 3) samples.push({ line, template: verdict.template ?? '' });
  }

  const elapsedMs = performance.now() - started;
  return {
    dataset: name,
    lines,
    blankLines,
    batches,
    templates: templates.size,
    unmatched,
    denied,
    samples,
    elapsedMs,
    linesPerSecond: elapsedMs === 0 ? 0 : (lines * 1000) / elapsedMs,
    peakRssMb: peakRss / (1024 * 1024),
  };
}

/** Render the Markdown report. */
function render(verdicts: readonly CorpusVerdict[], chunkSize: number): string {
  const out: string[] = [];
  const totalLines = verdicts.reduce((sum, v) => sum + v.lines, 0);
  const totalUnmatched = verdicts.reduce((sum, v) => sum + v.unmatched, 0);
  const totalDenied = verdicts.reduce((sum, v) => sum + v.denied, 0);
  const totalSeconds = verdicts.reduce((sum, v) => sum + v.elapsedMs, 0) / 1000;

  out.push('# Full scale — 2k slices are a sample, not the corpus', '');
  out.push(
    'No oracle exists at this scale in this environment, so nothing here is an accuracy',
    'number. What is measured needs no annotation: every line must be admitted by the',
    'template the memory holds for it, and no line may be left without one.',
    '',
  );
  out.push(`Batches of ${chunkSize.toLocaleString('en-US')} lines, one pipeline per corpus.`, '');
  out.push('| Dataset | Lines | Batches | Templates | Denied | Unmatched | Lines/s | Peak RSS |');
  out.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const v of verdicts) {
    out.push(
      `| ${v.dataset} | ${v.lines.toLocaleString('en-US')} | ${v.batches} | ${v.templates} | ` +
        `${v.denied} | ${v.unmatched} | ${Math.round(v.linesPerSecond).toLocaleString('en-US')} | ` +
        `${v.peakRssMb.toFixed(0)} MB |`,
    );
  }
  const rate = totalSeconds === 0 ? 0 : Math.round(totalLines / totalSeconds);
  out.push(
    `| **All** | **${totalLines.toLocaleString('en-US')}** | — | — | ` +
      `**${totalDenied.toLocaleString('en-US')}** | **${totalUnmatched.toLocaleString('en-US')}** | ` +
      `${rate.toLocaleString('en-US')} | — |`,
    '',
  );
  for (const v of verdicts) {
    if (v.samples.length === 0) continue;
    out.push(`## ${v.dataset} — worst ${v.samples.length}`, '');
    out.push('| Template | Line |');
    out.push('|---|---|');
    for (const sample of v.samples) {
      const line = sample.line.length > 200 ? `${sample.line.slice(0, 200)}…` : sample.line;
      out.push(`| \`${sample.template}\` | \`${line}\` |`);
    }
    out.push('');
  }
  return out.join('\n');
}

/**
 * Merge per-group runs into the one report.
 *
 * Fifty million lines take an hour on one core, and the corpora are independent, so
 * the run is normally split across processes. Merging by corpus order rather than by
 * arrival keeps the report identical to the one a single process would have written.
 */
async function merge(files: readonly string[], jsonPath: string, mdPath: string): Promise<void> {
  const verdicts: CorpusVerdict[] = [];
  for (const file of files) {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { verdicts: CorpusVerdict[] };
    verdicts.push(...parsed.verdicts);
  }
  const order = new Map(CORPUS_FILES.map((corpus, index) => [corpus.name, index]));
  verdicts.sort((a, b) => (order.get(a.dataset) ?? 0) - (order.get(b.dataset) ?? 0));

  const chunkSize = Number(flag('--chunk', '50000'));
  await writeFile(
    jsonPath,
    `${JSON.stringify({ ...{ generatedAt: new Date().toISOString() }, chunkSize, verdicts }, null, 2)}\n`,
  );
  await writeFile(mdPath, `${render(verdicts, chunkSize)}\n`);
  console.log(`merged ${verdicts.length} corpora into ${jsonPath} and ${mdPath}`);
}

async function main(): Promise<void> {
  const selector = flag('--datasets', 'all')!;
  const dir = flag('--dir', '.cache/full')!;
  const chunkSize = Number(flag('--chunk', '50000'));
  const limit = Number(flag('--limit', '0'));
  const jsonPath = flag('--json', 'benchmark/results/full-scale.json')!;
  const mdPath = flag('--md', 'benchmark/results/full-scale.md')!;

  const mergeFiles = flag('--merge');
  if (mergeFiles !== undefined) {
    await merge(mergeFiles.split(','), jsonPath, mdPath);
    return;
  }

  const corpora = select(selector);
  const verdicts: CorpusVerdict[] = [];

  for (const corpus of corpora) {
    const path = join(dir, corpus.file);
    try {
      await access(path);
    } catch {
      console.log(`skip ${corpus.name}: ${path} not present`);
      continue;
    }
    const verdict = await runCorpus(corpus.name, path, chunkSize, limit);
    verdicts.push(verdict);
    console.log(
      `${corpus.name.padEnd(12)} ${verdict.lines.toLocaleString('en-US').padStart(10)} lines  ` +
        `${String(verdict.templates).padStart(6)} templates  denied ${verdict.denied}  ` +
        `unmatched ${verdict.unmatched}  ${Math.round(verdict.linesPerSecond).toLocaleString('en-US')} lines/s`,
    );
  }

  if (verdicts.length === 0) throw new Error('no corpus was present — nothing to measure');

  const markdown = render(verdicts, chunkSize);
  await mkdir('benchmark/results', { recursive: true });
  await writeFile(
    jsonPath,
    `${JSON.stringify(
      { generatedAt: new Date().toISOString(), chunkSize, limit, verdicts },
      null,
      2,
    )}\n`,
  );
  await writeFile(mdPath, `${markdown}\n`);
  console.log(`wrote ${jsonPath} and ${mdPath}`);
}

await main();
