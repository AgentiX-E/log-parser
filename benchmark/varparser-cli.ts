/**
 * Build the 14-corpus VarParser head-to-head ledger from a measured deterministic
 * artefact.
 *
 * Zero tokens: reads numbers the deterministic CI stage already produced. Exists
 * so the "engine leads the strongest training-free LLM parser on the shared
 * 14-corpus denominator" claim is auditable per corpus, and so VarParser's printed
 * average (82.6% FTA) is compared against its own per-corpus rows (82.51% mean)
 * rather than repeated uncritically.
 *
 * Usage:
 *   npx tsx benchmark/varparser-cli.ts \
 *     --json benchmark/results/deterministic.json \
 *     --out  benchmark/results/varparser-ledger.json \
 *     --md   benchmark/results/varparser-ledger.md \
 *     --svg  docs/assets/varparser-head-to-head.svg
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { EngineDataset } from './head-to-head.js';
import {
  VARPARSER_PER_CORPUS_2K,
  VARPARSER_SOURCE_URL,
  compareToVarParser,
  renderVarParserMarkdown,
  renderVarParserSvg,
  selectVarParserCorpora,
  verifyVarParserTranscription,
} from './varparser-ledger.js';

interface CliArgs {
  readonly json: string;
  readonly out: string;
  readonly md: string;
  readonly svg: string;
  readonly label: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    json: get('--json') ?? 'benchmark/results/deterministic.json',
    out: get('--out') ?? 'benchmark/results/varparser-ledger.json',
    md: get('--md') ?? 'benchmark/results/varparser-ledger.md',
    svg: get('--svg') ?? 'docs/assets/varparser-head-to-head.svg',
    label: get('--label') ?? 'log-parser (Drain only)',
  };
}

interface ArtefactSystem {
  readonly label: string;
  readonly datasets: readonly {
    readonly dataset: string;
    readonly metrics: { readonly ga: number; readonly pa: number; readonly fta: number };
  }[];
}
interface Artefact {
  readonly systems: readonly ArtefactSystem[];
}

async function write(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, 'utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const guard = verifyVarParserTranscription();

  const artefact = JSON.parse(await readFile(args.json, 'utf8')) as Artefact;
  const system = artefact.systems.find((s) => s.label === args.label);
  if (!system) {
    throw new Error(`system label "${args.label}" not found in ${args.json}`);
  }

  const engineRows: readonly EngineDataset[] = system.datasets.map((d) => ({
    dataset: d.dataset,
    ga: d.metrics.ga,
    pa: d.metrics.pa,
    fta: d.metrics.fta,
  }));
  const selected = selectVarParserCorpora(engineRows);
  const result = compareToVarParser(selected, VARPARSER_PER_CORPUS_2K);

  const payload = {
    provenance: {
      engineArtefact: args.json,
      engineLabel: args.label,
      varparserSource: VARPARSER_SOURCE_URL,
      scale: '14 Loghub-2k corpora (Android and Windows excluded); FTA/PA comparable at 2k',
      transcriptionGuard: guard,
    },
    ...result,
  };

  await Promise.all([
    write(args.out, `${JSON.stringify(payload, null, 2)}\n`),
    write(args.md, `${renderVarParserMarkdown(result)}\n`),
    write(args.svg, renderVarParserSvg(result)),
  ]);

  process.stdout.write(
    `varparser-ledger: engine ${result.engineWins}W / VarParser ${result.varparserWins}L / ` +
      `${result.ties}T, paired macro delta ${(result.macroDelta * 100).toFixed(2)}pp ` +
      `(${(result.engineFtaMacro * 100).toFixed(2)}% vs ${(result.varparserFtaMacro * 100).toFixed(2)}%), ` +
      `vs printed average ${(result.publishedMacroDelta * 100).toFixed(2)}pp -> ${args.out}\n`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(`varparser-ledger failed: ${(err as Error).message}\n`);
  process.exitCode = 1;
});
