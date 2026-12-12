/**
 * Loghub corpus loading.
 *
 * Every accuracy number in this project is scored against the *published* oracle,
 * so the loader's only job is to reproduce the published input exactly:
 *
 *   input  = the `Content` column (log message body, header stripped)
 *   oracle = the `EventTemplate` column (abstract form, `<*>` wildcards)
 *
 * Both columns are taken from the same row, which guarantees that line `i` of the
 * input is annotated by line `i` of the oracle — the alignment precondition that
 * `computeTemplateMetrics` enforces.
 *
 * Annotation provenance matters: Loghub-2.0 (ISSTA 2024) re-annotated 14 systems
 * by hand and those corrected labels are the ones the recent leaderboards use.
 * Android and Windows are not part of that release, so they fall back to the
 * original Loghub annotation and are labelled as such instead of being silently
 * mixed in.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Papa from 'papaparse';
import { toAbstractTemplate } from '@agentix-e/log-parser-core';
import type { BenchmarkCorpus } from '@agentix-e/log-parser-core';

/** Where an oracle annotation comes from. */
export type Annotation = 'loghub-2.0-corrected' | 'loghub-1.0';

/** One annotation source for a dataset. */
export interface CorpusSource {
  readonly url: string;
  readonly annotation: Annotation;
}

/** Dataset identity plus its annotation sources in preference order. */
export interface CorpusSpec {
  readonly name: string;
  readonly category: string;
  readonly sources: readonly CorpusSource[];
}

const LOGHUB2 = 'loghub-2.0-corrected';
const LOGHUB1 = 'loghub-1.0';

function corrected(name: string): CorpusSource {
  return {
    url: `https://raw.githubusercontent.com/logpai/loghub-2.0/main/2k_dataset/${name}/${name}_2k.log_structured_corrected.csv`,
    annotation: LOGHUB2,
  };
}

function legacy(name: string): CorpusSource {
  return {
    url: `https://raw.githubusercontent.com/logpai/logparser/main/data/loghub_2k/${name}/${name}_2k.log_structured.csv`,
    annotation: LOGHUB1,
  };
}

/**
 * The 16 Loghub-2k systems used by every published comparison.
 *
 * Ordering follows the Loghub paper's category grouping so that per-category
 * averages are stable.
 */
export const CORPUS_SPECS: readonly CorpusSpec[] = [
  {
    name: 'HDFS',
    category: 'Distributed Systems',
    sources: [corrected('HDFS'), legacy('HDFS')],
  },
  {
    name: 'Hadoop',
    category: 'Distributed Systems',
    sources: [corrected('Hadoop'), legacy('Hadoop')],
  },
  {
    name: 'Spark',
    category: 'Distributed Systems',
    sources: [corrected('Spark'), legacy('Spark')],
  },
  {
    name: 'OpenStack',
    category: 'Distributed Systems',
    sources: [corrected('OpenStack'), legacy('OpenStack')],
  },
  {
    name: 'Zookeeper',
    category: 'Distributed Systems',
    sources: [corrected('Zookeeper'), legacy('Zookeeper')],
  },
  {
    name: 'BGL',
    category: 'Supercomputers',
    sources: [corrected('BGL'), legacy('BGL')],
  },
  {
    name: 'HPC',
    category: 'Supercomputers',
    sources: [corrected('HPC'), legacy('HPC')],
  },
  {
    name: 'Thunderbird',
    category: 'Supercomputers',
    sources: [corrected('Thunderbird'), legacy('Thunderbird')],
  },
  {
    name: 'Linux',
    category: 'Operating Systems',
    sources: [corrected('Linux'), legacy('Linux')],
  },
  {
    name: 'Mac',
    category: 'Operating Systems',
    sources: [corrected('Mac'), legacy('Mac')],
  },
  {
    name: 'Windows',
    category: 'Operating Systems',
    sources: [legacy('Windows')],
  },
  {
    name: 'Apache',
    category: 'Server Applications',
    sources: [corrected('Apache'), legacy('Apache')],
  },
  {
    name: 'OpenSSH',
    category: 'Server Applications',
    sources: [corrected('OpenSSH'), legacy('OpenSSH')],
  },
  {
    name: 'Android',
    category: 'Mobile Systems',
    sources: [legacy('Android')],
  },
  {
    name: 'HealthApp',
    category: 'Mobile Systems',
    sources: [corrected('HealthApp'), legacy('HealthApp')],
  },
  {
    name: 'Proxifier',
    category: 'Standalone Software',
    sources: [corrected('Proxifier'), legacy('Proxifier')],
  },
];

/** A corpus plus the provenance needed to reproduce it. */
export interface LoadedCorpus extends BenchmarkCorpus {
  readonly annotation: Annotation;
  readonly sourceUrl: string;
}

/** Options for {@link loadCorpus}. */
export interface CorpusLoaderOptions {
  /** Directory for the CSV cache. Defaults to `.cache/loghub`. */
  readonly cacheDir?: string;
  /** Ignore the cache and re-download. */
  readonly refresh?: boolean;
  /** Injectable fetch, for tests. */
  readonly fetchImpl?: typeof fetch;
  /** Cache missing or failed downloads instead of throwing. */
  readonly allowNetwork?: boolean;
}

interface OracleRow {
  readonly Content?: string;
  readonly EventTemplate?: string;
}

/**
 * Parse a Loghub structured CSV into aligned lines and oracle templates.
 *
 * Rows with an empty `Content` are dropped: several releases contain a trailing
 * blank line, and a blank input line would otherwise be scored as a template.
 */
export function parseStructuredCsv(text: string): { lines: string[]; oracle: string[] } {
  const parsed = Papa.parse<OracleRow>(text, {
    header: true,
    skipEmptyLines: 'greedy',
  });

  const lines: string[] = [];
  const oracle: string[] = [];

  for (const row of parsed.data) {
    const content = row.Content;
    if (content === undefined || content.trim() === '') continue;
    lines.push(content);
    oracle.push(toAbstractTemplate(row.EventTemplate ?? ''));
  }

  if (lines.length === 0) {
    throw new Error('structured CSV produced no rows with a Content column');
  }
  return { lines, oracle };
}

async function fetchText(url: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(url, { headers: { 'User-Agent': 'log-parser-benchmark/2.0' } });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return await response.text();
}

/**
 * Load one dataset, preferring the hand-corrected Loghub-2.0 annotation.
 *
 * A cached CSV is keyed by annotation, not by dataset name, so a run that fell
 * back to the legacy annotation can never masquerade as a corrected one later.
 */
export async function loadCorpus(
  spec: CorpusSpec,
  options: CorpusLoaderOptions = {},
): Promise<LoadedCorpus> {
  const cacheDir = options.cacheDir ?? '.cache/loghub';
  const fetchImpl = options.fetchImpl ?? fetch;
  const failures: string[] = [];

  for (const source of spec.sources) {
    const cachePath = join(cacheDir, `${spec.name}.${source.annotation}.csv`);
    try {
      const cached = options.refresh ? null : await readFile(cachePath, 'utf8').catch(() => null);
      const text = cached ?? (await fetchText(source.url, fetchImpl));

      if (cached === null) {
        await mkdir(cacheDir, { recursive: true });
        await writeFile(cachePath, text, 'utf8');
      }

      const { lines, oracle } = parseStructuredCsv(text);
      return {
        name: spec.name,
        category: spec.category,
        lines,
        oracle,
        annotation: source.annotation,
        sourceUrl: source.url,
      };
    } catch (error) {
      failures.push(
        `${source.annotation}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  throw new Error(`could not load ${spec.name} — ${failures.join('; ')}`);
}

/** Load several datasets sequentially, reporting progress as each lands. */
export async function loadCorpora(
  specs: readonly CorpusSpec[],
  options: CorpusLoaderOptions = {},
  onLoaded?: (corpus: LoadedCorpus) => void,
): Promise<LoadedCorpus[]> {
  const corpora: LoadedCorpus[] = [];
  for (const spec of specs) {
    const corpus = await loadCorpus(spec, options);
    onLoaded?.(corpus);
    corpora.push(corpus);
  }
  return corpora;
}

/** Resolve `--datasets` selectors against the registry. */
export function selectSpecs(selector: string | undefined): CorpusSpec[] {
  if (selector === undefined || selector === 'all' || selector === '') return [...CORPUS_SPECS];

  const wanted = selector
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0);

  const selected = CORPUS_SPECS.filter((spec) => wanted.includes(spec.name.toLowerCase()));
  const missing = wanted.filter(
    (name) => !CORPUS_SPECS.some((spec) => spec.name.toLowerCase() === name),
  );
  if (missing.length > 0) {
    throw new Error(
      `unknown dataset(s): ${missing.join(', ')}. Available: ${CORPUS_SPECS.map((spec) => spec.name).join(', ')}`,
    );
  }
  return selected;
}
