/**
 * Render a benchmark artefact as one self-contained HTML page.
 *
 * The published report is not a second implementation of the metrics: it is the JSON
 * the harness wrote, formatted. Anything the page states can be traced to a field in
 * that file, and the file is uploaded beside the page, so a reader who distrusts the
 * table can re-render it or diff it.
 *
 * Usage:
 *   npx tsx benchmark/render-report.ts \
 *     --json benchmark/results/deterministic.json \
 *     --svg  benchmark/results/deterministic.svg \
 *     --svg  benchmark/results/deterministic.ga.svg \
 *     --svg  benchmark/results/deterministic.pa.svg \
 *     --out  site/index.html
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

interface Metrics {
  readonly ga: number;
  readonly fga: number;
  readonly pa: number;
  readonly pta: number;
  readonly rta: number;
  readonly fta: number;
}

interface DatasetResult {
  readonly dataset: string;
  readonly category: string;
  readonly metrics: Metrics;
  readonly cost: { readonly tokensPerThousandLines: number; readonly usdPerThousandLines: number };
}

interface SystemResult {
  readonly system: string;
  readonly label: string;
  readonly family: string;
  readonly model?: string;
  readonly macro: Metrics;
  readonly cost: { readonly tokensPerThousandLines: number; readonly usdPerThousandLines: number };
  readonly elapsedMs: number;
  readonly datasets: readonly DatasetResult[];
  readonly failures: readonly string[];
}

interface Report {
  readonly provenance: {
    readonly commit: string;
    readonly generatedAt: string;
    readonly node: string;
    readonly provider: string | null;
    readonly protocol: string;
  };
  readonly corpora: readonly {
    readonly name: string;
    readonly category: string;
    readonly annotation: string;
    readonly sourceUrl: string;
    readonly lines: number;
    readonly oracleTemplates: number;
  }[];
  readonly systems: readonly SystemResult[];
}

const PERCENT_METRICS = ['ga', 'fga', 'pa', 'pta', 'rta', 'fta'] as const;

/** One decimal, so `0.798` reads as `79.8`. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The best value in a column, so the leader can be marked rather than coloured. */
function best(values: readonly number[]): number {
  return Math.max(...values);
}

/** Systems in descending macro FTA: the page is a ranking, so it reads like one. */
function ranked(report: Report): readonly SystemResult[] {
  return [...report.systems].sort((a, b) => b.macro.fta - a.macro.fta);
}

function leaderboard(report: Report): string {
  const header = [
    '<th class="left">System</th>',
    ...PERCENT_METRICS.map((metric) => `<th>${metric.toUpperCase()}</th>`),
    '<th>tok/1k</th>',
    '<th>$/1k</th>',
  ].join('');

  const rows = ranked(report)
    .map((system) => {
      const cells = PERCENT_METRICS.map((metric) => {
        const value = system.macro[metric];
        const isBest = value === best(report.systems.map((other) => other.macro[metric]));
        return `<td class="num${isBest ? ' best' : ''}">${percent(value)}</td>`;
      }).join('');
      const model =
        system.model === undefined ? '' : ` <span class="muted">${escapeHtml(system.model)}</span>`;
      return `<tr><td class="left">${escapeHtml(system.label)}${model}</td>${cells}<td class="num">${system.cost.tokensPerThousandLines.toLocaleString('en-US')}</td><td class="num">$${system.cost.usdPerThousandLines.toFixed(3)}</td></tr>`;
    })
    .join('\n');

  return `<table class="board"><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** The per-dataset matrix, transposed: one row per corpus, one column per system. */
function datasetMatrix(report: Report): string {
  const names = report.corpora.map((corpus) => corpus.name);
  const header = [
    '<th class="left">Dataset</th>',
    ...ranked(report).map((system) => `<th>${escapeHtml(system.label)}</th>`),
  ].join('');

  const rows = names
    .map((name) => {
      const entries = ranked(report).map((system) =>
        system.datasets.find((dataset) => dataset.dataset === name),
      );
      // Best across systems for this corpus, not each system's own best: the matrix
      // exists to compare systems, so the mark has to mean the same thing in a row.
      const bestInRow = best(
        entries.filter((entry) => entry !== undefined).map((entry) => entry.metrics.fta),
      );
      const cells = entries
        .map((entry) => {
          if (entry === undefined) return '<td class="num muted">—</td>';
          const isBest = entry.metrics.fta === bestInRow;
          return `<td class="num${isBest ? ' best' : ''}">${percent(entry.metrics.fta)}</td>`;
        })
        .join('');
      return `<tr><td class="left">${escapeHtml(name)}</td>${cells}</tr>`;
    })
    .join('\n');

  return `<table class="matrix"><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table>`;
}

function corpusTable(report: Report): string {
  const rows = report.corpora
    .map(
      (corpus) =>
        `<tr><td class="left">${escapeHtml(corpus.name)}</td><td class="left">${escapeHtml(corpus.category)}</td><td class="left">${escapeHtml(corpus.annotation)}</td><td class="num">${corpus.lines.toLocaleString('en-US')}</td><td class="num">${corpus.oracleTemplates}</td></tr>`,
    )
    .join('\n');
  return `<table><thead><tr><th class="left">Dataset</th><th class="left">Category</th><th class="left">Annotation</th><th>Lines</th><th>Oracle templates</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function render(report: Report, svgs: readonly string[]): string {
  const lines = report.corpora.reduce((sum, corpus) => sum + corpus.lines, 0);
  const leader = ranked(report)[0];
  const headline =
    leader === undefined
      ? ''
      : ['ga', 'pa', 'fta']
          .map(
            (metric) =>
              `<div class="card"><div class="key">${metric.toUpperCase()}</div><div class="value">${percent(leader.macro[metric as keyof Metrics])}<span>%</span></div></div>`,
          )
          .join('');

  const sotaReferences = report.systems.filter(
    (system) => system.family === 'published' || system.family === 'competitor',
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>log-parser — Loghub-2.0 benchmark</title>
<style>
:root { color-scheme: light dark; --fg:#111418; --muted:#6b7280; --line:#e5e7eb; --bg:#ffffff; --panel:#f8fafc; --accent:#1d4ed8; }
@media (prefers-color-scheme: dark) { :root { --fg:#e5e7eb; --muted:#9ca3af; --line:#2a2f38; --bg:#0f1115; --panel:#151922; --accent:#60a5fa; } }
* { box-sizing: border-box; }
body { margin:0; padding:40px 24px 80px; background:var(--bg); color:var(--fg);
  font:15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
main { max-width: 1080px; margin: 0 auto; }
h1 { font-size: 28px; margin: 0 0 6px; letter-spacing: -0.02em; }
h2 { font-size: 17px; margin: 44px 0 10px; letter-spacing: -0.01em; }
p.lede { color: var(--muted); margin: 0 0 26px; }
.cards { display:flex; gap:14px; flex-wrap:wrap; margin: 26px 0 6px; }
.card { flex:1 1 160px; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px 16px; }
.card .key { color:var(--muted); font-size:12px; letter-spacing:.08em; }
.card .value { font-size:30px; font-weight:600; letter-spacing:-0.02em; }
.card .value span { font-size:15px; font-weight:400; color:var(--muted); margin-left:2px; }
table { width:100%; border-collapse:collapse; font-size:14px; }
th, td { border-bottom:1px solid var(--line); padding:7px 10px; }
th { font-weight:600; font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); text-align:right; }
td.num { text-align:right; font-variant-numeric: tabular-nums; }
td.left, th.left { text-align:left; }
td.best { font-weight:600; color:var(--accent); }
.muted { color:var(--muted); }
.chart { border:1px solid var(--line); border-radius:10px; padding:10px; background:var(--panel); overflow-x:auto; }
.chart svg { max-width:100%; height:auto; display:block; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:13px; background:var(--panel); border:1px solid var(--line); border-radius:5px; padding:1px 5px; }
footer { margin-top:56px; padding-top:18px; border-top:1px solid var(--line); color:var(--muted); font-size:13px; }
</style>
</head>
<body>
<main>
<h1>log-parser — Loghub-2.0 benchmark</h1>
<p class="lede">${report.corpora.length} corpora, ${lines.toLocaleString('en-US')} lines, TA-Eval-Rep metrics against the published oracle.
Commit <code>${escapeHtml(report.provenance.commit)}</code>, generated ${escapeHtml(report.provenance.generatedAt)}, provider ${escapeHtml(report.provenance.provider ?? 'none')}.</p>

<div class="cards">${headline}</div>
<p class="lede">Macro averages of the leading system, <strong>${escapeHtml(leader?.label ?? '')}</strong>. Higher is better on every column; the leader in each column is marked.</p>

<h2>Leaderboard</h2>
${leaderboard(report)}

<h2>Accuracy versus token cost</h2>
<p class="lede">One chart per published column, from the same artefact. The three metrics do not rank
systems the same way, so each is plotted rather than implied.</p>
${svgs.map((svg) => `<div class="chart">${svg}</div>`).join('\n')}

<h2>Per-dataset FTA</h2>
${datasetMatrix(report)}

${sotaReferences.length === 0 ? '' : `<h2>Published references in this run</h2>${leaderboard({ ...report, systems: sotaReferences })}`}

<h2>Corpora</h2>
${corpusTable(report)}

<footer>
<p>Reproduce: <code>pnpm install &amp;&amp; pnpm build &amp;&amp; npx tsx benchmark/loghub-benchmark.ts --systems drain-ts-default,engine</code>.
The page is rendered from the JSON artefact the same run uploaded, so no number here is transcribed by hand.</p>
<p>${escapeHtml(report.provenance.protocol)}. Node ${escapeHtml(report.provenance.node)}.</p>
</footer>
</main>
</body>
</html>
`;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const withEquals = argv.find((arg) => arg.startsWith(`${flag}=`));
    if (withEquals) return withEquals.slice(flag.length + 1);
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };

  const collect = (flag: string): string[] => {
    const values: string[] = [];
    argv.forEach((arg, index) => {
      const following = argv[index + 1];
      if (arg === flag && following !== undefined) values.push(following);
      else if (arg.startsWith(`${flag}=`)) values.push(arg.slice(flag.length + 1));
    });
    return values;
  };

  const jsonPath = get('--json') ?? 'benchmark/results/deterministic.json';
  // `--svg` is repeatable: the page embeds every chart the run produced, in the
  // order the caller listed them. Defaulting to the F1 chart keeps a one-chart
  // invocation working exactly as it did.
  const svgPaths = collect('--svg');
  const outPath = get('--out') ?? 'site/index.html';

  const report = JSON.parse(await readFile(jsonPath, 'utf8')) as Report;
  if (report.systems.length === 0) throw new Error(`${jsonPath}: no systems`);

  const charts = svgPaths.length === 0 ? [jsonPath.replace(/\.json$/, '.svg')] : svgPaths;
  const svgs = await Promise.all(
    charts.map((path) =>
      readFile(path, 'utf8')
        .then((text) => text.replace(/<\?xml[^>]*\?>/, ''))
        .catch(() => `<p class="muted">chart unavailable: ${escapeHtml(path)}</p>`),
    ),
  );
  const html = render(report, svgs);

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, html, 'utf8');
  console.log(
    `wrote ${outPath} from ${jsonPath} (${report.systems.length} systems, ${report.corpora.length} corpora)`,
  );
}

await main();
