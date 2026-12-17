/**
 * Do the offline-competitor numbers published in docs/evaluation.md describe
 * the measured artefact?
 *
 * The same-input recheck of `log-ai-compressor` v3.7.3 was run once, recorded
 * in `benchmark/baselines/offline-competitor.json`, and quoted in the evaluation
 * page. Competitor runs are not repeated per commit (the numbers are a fixed
 * baseline, not a moving target), so this gate is what keeps the published
 * table from drifting away from the artefact it came from — the same failure
 * mode `verify:numbers` and `verify:diagnostics` exist to stop.
 */

import { readFile } from 'node:fs/promises';

export interface OfflineCompetitorMetrics {
  readonly ga: number;
  readonly pa: number;
  readonly pta: number;
  readonly rta: number;
  readonly fta: number;
  readonly cleanPa: number;
}

export interface OfflineCompetitorCorpusRow {
  readonly dataset: string;
  readonly competitor: OfflineCompetitorMetrics & {
    readonly clusters: number;
    readonly missingPredictions: number;
  };
  readonly engine: OfflineCompetitorMetrics;
}

export interface OfflineCompetitorArtifact {
  readonly corpora: readonly OfflineCompetitorCorpusRow[];
  readonly macro: {
    readonly all16: {
      readonly competitor: OfflineCompetitorMetrics;
      readonly engine: OfflineCompetitorMetrics;
    };
    readonly shared14: {
      readonly competitor: OfflineCompetitorMetrics;
      readonly engine: OfflineCompetitorMetrics;
    };
  };
}

export interface OfflineCompetitorMismatch {
  readonly where: string;
  readonly claim: string;
  readonly measured: string;
}

const pct = (ratio: number): string => `${(ratio * 100).toFixed(2)}%`;
const signed = (delta: number): string => `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(2)}pp`;

function check(
  mismatches: OfflineCompetitorMismatch[],
  where: string,
  claim: string,
  measured: string,
): void {
  if (claim.trim() !== measured) mismatches.push({ where, claim: claim.trim(), measured });
}

/**
 * Recompute every macro from the per-corpus rows so the summary cannot
 * disagree with the evidence underneath it.
 */
export function offlineCompetitorConsistencyMismatches(
  artifact: OfflineCompetitorArtifact,
): OfflineCompetitorMismatch[] {
  const mismatches: OfflineCompetitorMismatch[] = [];
  const groups: readonly [string, readonly OfflineCompetitorCorpusRow[]][] = [
    ['all16', artifact.corpora],
    [
      'shared14',
      artifact.corpora.filter((row) => row.dataset !== 'Android' && row.dataset !== 'Windows'),
    ],
  ];
  const fields = ['ga', 'pa', 'pta', 'rta', 'fta', 'cleanPa'] as const;
  for (const [label, rows] of groups) {
    const macro = artifact.macro[label as 'all16' | 'shared14'];
    for (const who of ['competitor', 'engine'] as const) {
      for (const field of fields) {
        const recomputed = rows.reduce((sum, row) => sum + row[who][field], 0) / rows.length;
        const stored = macro[who][field];
        if (Math.abs(recomputed - stored) > 1e-6) {
          mismatches.push({
            where: `offline-competitor: ${label} ${who} ${field}`,
            claim: stored.toFixed(6),
            measured: recomputed.toFixed(6),
          });
        }
      }
    }
  }
  return mismatches;
}

/** Check the summary table and the sentences that cite the artefact. */
export function offlineCompetitorDocMismatches(
  evaluation: string,
  artifact: OfflineCompetitorArtifact,
): OfflineCompetitorMismatch[] {
  const mismatches: OfflineCompetitorMismatch[] = [];
  const flat = evaluation.replace(/\s+/g, ' ');
  const all16 = artifact.macro.all16;
  const shared14 = artifact.macro.shared14;

  const rowPattern =
    /\|\s*(?:\*\*)?(log-ai-compressor 3\.7\.3|log-parser)(?:\*\*)?\s*\|\s*(16|14)\s*\|\s*(\*?\*?[\d.]+%\*?\*?)\s*\|\s*(\*?\*?[\d.]+%\*?\*?)\s*\|\s*(\*?\*?[\d.]+%\*?\*?)\s*\|\s*(\*?\*?[\d.]+%\*?\*?)\s*\|/g;
  const expected = new Map<string, { ga: string; pa: string; fta: string; clean: string }>();
  for (const [label, macro] of [
    ['16', all16],
    ['14', shared14],
  ] as const) {
    expected.set(`log-ai-compressor-${label}`, {
      ga: pct(macro.competitor.ga),
      pa: pct(macro.competitor.pa),
      fta: pct(macro.competitor.fta),
      clean: pct(macro.competitor.cleanPa),
    });
    expected.set(`log-parser-${label}`, {
      ga: pct(macro.engine.ga),
      pa: pct(macro.engine.pa),
      fta: pct(macro.engine.fta),
      clean: pct(macro.engine.cleanPa),
    });
  }
  const seen = new Set<string>();
  for (const match of evaluation.matchAll(rowPattern)) {
    const system = match[1]!.includes('log-ai-compressor') ? 'log-ai-compressor' : 'log-parser';
    const key = `${system}-${match[2]}`;
    const want = expected.get(key);
    if (want === undefined) continue;
    seen.add(key);
    const strip = (cell: string): string => cell.replace(/\*/g, '');
    check(mismatches, `${key} GA`, strip(match[3]!), want.ga);
    check(mismatches, `${key} PA`, strip(match[4]!), want.pa);
    check(mismatches, `${key} FTA`, strip(match[5]!), want.fta);
    check(mismatches, `${key} clean_content PA`, strip(match[6]!), want.clean);
  }
  for (const key of expected.keys()) {
    if (!seen.has(key)) {
      mismatches.push({ where: `evaluation.md: ${key} row`, claim: '(missing)', measured: key });
    }
  }

  const deltas =
    /leads by \*\*([+-][\d.]+pp) GA, ([+-][\d.]+pp) PA and ([+-][\d.]+pp) FTA\*\*, and by \*\*([+-][\d.]+pp)\*\* under the competitor's own relaxed PA/.exec(
      flat,
    );
  if (deltas === null) {
    mismatches.push({
      where: 'evaluation.md: offline competitor deltas',
      claim: '(missing)',
      measured: 'present',
    });
  } else {
    check(
      mismatches,
      'evaluation.md: offline competitor GA delta',
      deltas[1]!,
      signed(shared14.engine.ga - shared14.competitor.ga),
    );
    check(
      mismatches,
      'evaluation.md: offline competitor PA delta',
      deltas[2]!,
      signed(shared14.engine.pa - shared14.competitor.pa),
    );
    check(
      mismatches,
      'evaluation.md: offline competitor FTA delta',
      deltas[3]!,
      signed(shared14.engine.fta - shared14.competitor.fta),
    );
    check(
      mismatches,
      'evaluation.md: offline competitor relaxed PA delta',
      deltas[4]!,
      signed(shared14.engine.cleanPa - shared14.competitor.cleanPa),
    );
  }

  const byName = new Map(artifact.corpora.map((row) => [row.dataset, row]));
  const mac = byName.get('Mac');
  const macRow = /Mac only \((\*?[\d.]+%\*? against \*?[\d.]+%\*?)\)/.exec(flat);
  if (mac === undefined || macRow === null) {
    mismatches.push({
      where: 'evaluation.md: offline competitor Mac GA',
      claim: macRow?.[1] ?? '(missing)',
      measured:
        mac === undefined
          ? '(no Mac row)'
          : `${pct(mac.competitor.ga)} against ${pct(mac.engine.ga)}`,
    });
  } else {
    check(
      mismatches,
      'evaluation.md: offline competitor Mac GA',
      macRow[1]!.replace(/\*/g, ''),
      `${pct(mac.competitor.ga)} against ${pct(mac.engine.ga)}`,
    );
  }

  const hdfs = byName.get('HDFS');
  const hdfsRow = /on HDFS the engine scores ([\d.]+%) PA against ([\d.]+%)/.exec(flat);
  if (hdfs === undefined || hdfsRow === null) {
    mismatches.push({
      where: 'evaluation.md: offline competitor HDFS PA',
      claim: hdfsRow?.[1] ?? '(missing)',
      measured: hdfs === undefined ? '(no HDFS row)' : pct(hdfs.engine.pa),
    });
  } else {
    check(
      mismatches,
      'evaluation.md: offline competitor HDFS engine PA',
      hdfsRow[1]!,
      pct(hdfs.engine.pa),
    );
    check(
      mismatches,
      'evaluation.md: offline competitor HDFS competitor PA',
      hdfsRow[2]!,
      pct(hdfs.competitor.pa),
    );
  }

  const gaps =
    /leaves ([\d,]+) HealthApp lines and ([\d,]+) Android lines without a template of their own/.exec(
      flat,
    );
  const health = byName.get('HealthApp');
  const android = byName.get('Android');
  if (gaps === null || health === undefined || android === undefined) {
    mismatches.push({
      where: 'evaluation.md: offline competitor missing predictions',
      claim: gaps === null ? '(missing)' : `${gaps[1]} / ${gaps[2]}`,
      measured: `${health?.competitor.missingPredictions} / ${android?.competitor.missingPredictions}`,
    });
  } else {
    check(
      mismatches,
      'evaluation.md: offline competitor HealthApp missing',
      gaps[1]!.replace(/,/g, ''),
      String(health.competitor.missingPredictions),
    );
    check(
      mismatches,
      'evaluation.md: offline competitor Android missing',
      gaps[2]!.replace(/,/g, ''),
      String(android.competitor.missingPredictions),
    );
  }

  return mismatches;
}

async function main(): Promise<void> {
  const [artifactText, evaluation] = await Promise.all([
    readFile('benchmark/baselines/offline-competitor.json', 'utf8'),
    readFile('docs/evaluation.md', 'utf8'),
  ]);
  const artifact = JSON.parse(artifactText) as OfflineCompetitorArtifact;
  const mismatches = [
    ...offlineCompetitorConsistencyMismatches(artifact),
    ...offlineCompetitorDocMismatches(evaluation, artifact),
  ];
  if (mismatches.length > 0) {
    for (const mismatch of mismatches) {
      console.error(
        `::error::${mismatch.where}: document says ${mismatch.claim}, run says ${mismatch.measured}`,
      );
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    'verified offline competitor recheck (log-ai-compressor 3.7.3 on 16 Loghub-2k corpora) ' +
      'against docs/evaluation.md',
  );
}

if (process.argv[1]?.endsWith('verify-offline-competitor.ts') === true) {
  await main();
}
