/**
 * Build the per-corpus head-to-head ledger from a measured deterministic artefact.
 *
 * Zero tokens: this reads numbers the deterministic CI stage already produced;
 * it never calls an LLM. It exists to make the "engine leads SCOPE" claim
 * auditable at the corpus level rather than as one macro that hides where the
 * wins and losses actually are.
 *
 * Usage:
 *   npx tsx benchmark/head-to-head-cli.ts \
 *     --json benchmark/results/deterministic.json \
 *     --out  benchmark/results/head-to-head.json \
 *     --md   benchmark/results/head-to-head.md \
 *     --svg  docs/assets/head-to-head.svg
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  SCOPE_PER_CORPUS_2K,
  SCOPE_SOURCE_URL,
  SCOPE_MACRO_PUBLISHED,
  macroOf,
  headToHead,
  renderHeadToHeadMarkdown,
  renderHeadToHeadSvg,
  type EngineDataset,
} from './head-to-head.js';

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
    out: get('--out') ?? 'benchmark/results/head-to-head.json',
    md: get('--md') ?? 'benchmark/results/head-to-head.md',
    svg: get('--svg') ?? 'docs/assets/head-to-head.svg',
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

/** Recompute SCOPE's published macros; throw before writing if they drift. */
function assertTranscription(): { readonly fta: number; readonly pa: number } {
  const fta = macroOf(SCOPE_PER_CORPUS_2K, 'fta');
  const pa = macroOf(SCOPE_PER_CORPUS_2K, 'pa');
  if (
    Math.abs(fta - SCOPE_MACRO_PUBLISHED.fta) > 5e-5 ||
    Math.abs(pa - SCOPE_MACRO_PUBLISHED.pa) > 5e-5
  ) {
    throw new Error(
      `SCOPE transcription guard failed: recomputed ${fta.toFixed(4)}/${pa.toFixed(4)} ` +
        `vs published ${SCOPE_MACRO_PUBLISHED.fta}/${SCOPE_MACRO_PUBLISHED.pa}`,
    );
  }
  return { fta, pa };
}

async function write(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, 'utf8');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const guard = assertTranscription();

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
  const result = headToHead(engineRows, SCOPE_PER_CORPUS_2K);

  const payload = {
    provenance: {
      engineArtefact: args.json,
      engineLabel: args.label,
      scopeSource: SCOPE_SOURCE_URL,
      scale: '16 corpora x 2,000 lines; FTA/PA comparable, SCOPE GA uses looser evaluator',
      transcriptionGuard: guard,
    },
    ...result,
  };

  await Promise.all([
    write(args.out, `${JSON.stringify(payload, null, 2)}\n`),
    write(args.md, `${renderHeadToHeadMarkdown(result)}\n`),
    write(args.svg, renderHeadToHeadSvg(result)),
  ]);

  process.stdout.write(
    `head-to-head: engine ${result.engineWins}W / SCOPE ${result.scopeWins}L / ` +
      `${result.ties}T, macro delta ${(result.macroDelta * 100).toFixed(2)}pp ` +
      `(${(result.engineFtaMacro * 100).toFixed(2)}% vs ` +
      `${(result.scopeFtaMacro * 100).toFixed(2)}%) -> ${args.out}\n`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(`head-to-head failed: ${(err as Error).message}\n`);
  process.exitCode = 1;
});
