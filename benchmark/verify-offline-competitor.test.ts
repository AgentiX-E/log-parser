import { describe, expect, it } from 'vitest';

import {
  offlineCompetitorConsistencyMismatches,
  offlineCompetitorDocMismatches,
  type OfflineCompetitorArtifact,
  type OfflineCompetitorCorpusRow,
  type OfflineCompetitorMetrics,
} from './verify-offline-competitor.js';

const metrics = (
  ga: number,
  pa: number,
  fta: number,
  cleanPa: number,
): OfflineCompetitorMetrics => ({
  ga,
  pa,
  pta: pa,
  rta: fta,
  fta,
  cleanPa,
});

const BASE_COMPETITOR = metrics(0.85, 0.55, 0.6, 0.82);
const BASE_ENGINE = metrics(0.97, 0.91, 0.82, 0.95);

function row(
  dataset: string,
  competitor: OfflineCompetitorMetrics = BASE_COMPETITOR,
  engine: OfflineCompetitorMetrics = BASE_ENGINE,
  missingPredictions = 0,
): OfflineCompetitorCorpusRow {
  return {
    dataset,
    competitor: { ...competitor, clusters: 10, missingPredictions },
    engine,
  };
}

function buildArtifact(): OfflineCompetitorArtifact {
  const names = [
    'HDFS',
    'Hadoop',
    'Spark',
    'OpenStack',
    'Zookeeper',
    'BGL',
    'HPC',
    'Thunderbird',
    'Linux',
    'Mac',
    'Windows',
    'Apache',
    'OpenSSH',
    'Android',
    'HealthApp',
    'Proxifier',
  ];
  const corpora = names.map((name) => {
    if (name === 'Mac') {
      return row(name, metrics(0.86, 0.4, 0.5, 0.8), metrics(0.84, 0.7, 0.6, 0.88));
    }
    if (name === 'HDFS') {
      return row(name, metrics(0.99, 0.6, 0.5, 1), metrics(1, 1, 1, 1));
    }
    if (name === 'HealthApp') return row(name, BASE_COMPETITOR, BASE_ENGINE, 247);
    if (name === 'Android') return row(name, BASE_COMPETITOR, BASE_ENGINE, 4);
    return row(name);
  });
  const macroOf = (rows: readonly OfflineCompetitorCorpusRow[]) => {
    const mean = (who: 'competitor' | 'engine', field: keyof OfflineCompetitorMetrics): number =>
      rows.reduce((sum, item) => sum + item[who][field], 0) / rows.length;
    return {
      competitor: {
        ga: mean('competitor', 'ga'),
        pa: mean('competitor', 'pa'),
        pta: mean('competitor', 'pta'),
        rta: mean('competitor', 'rta'),
        fta: mean('competitor', 'fta'),
        cleanPa: mean('competitor', 'cleanPa'),
      },
      engine: {
        ga: mean('engine', 'ga'),
        pa: mean('engine', 'pa'),
        pta: mean('engine', 'pta'),
        rta: mean('engine', 'rta'),
        fta: mean('engine', 'fta'),
        cleanPa: mean('engine', 'cleanPa'),
      },
    };
  };
  return {
    corpora,
    macro: {
      all16: macroOf(corpora),
      shared14: macroOf(
        corpora.filter((item) => item.dataset !== 'Android' && item.dataset !== 'Windows'),
      ),
    },
  };
}

const ARTIFACT = buildArtifact();
const pct = (value: number): string => `${(value * 100).toFixed(2)}%`;
const signed = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(2)}pp`;

function documentWith(overrides: Partial<Record<string, string>> = {}): string {
  const { all16, shared14 } = ARTIFACT.macro;
  const mac = ARTIFACT.corpora.find((item) => item.dataset === 'Mac')!;
  const hdfs = ARTIFACT.corpora.find((item) => item.dataset === 'HDFS')!;
  const line = (
    system: string,
    count: number,
    macro: { ga: number; pa: number; fta: number; cleanPa: number },
    bold: boolean,
  ): string => {
    const cell = (value: number): string => (bold ? `**${pct(value)}**` : pct(value));
    return `| ${system} | ${count} | ${cell(macro.ga)} | ${cell(macro.pa)} | ${cell(macro.fta)} | ${cell(macro.cleanPa)} |`;
  };
  const rows = [
    line('log-ai-compressor 3.7.3', 16, all16.competitor, false),
    line('log-parser', 16, all16.engine, true),
    line('log-ai-compressor 3.7.3', 14, shared14.competitor, false),
    line('log-parser', 14, shared14.engine, true),
  ];
  if (overrides.row16 !== undefined) rows[1] = overrides.row16;
  const sentences = [
    'On the shared fourteen corpora the engine leads by ' +
      `**${signed(shared14.engine.ga - shared14.competitor.ga)} GA, ` +
      `${signed(shared14.engine.pa - shared14.competitor.pa)} PA and ` +
      `${signed(shared14.engine.fta - shared14.competitor.fta)} FTA**, and by ` +
      `**${signed(shared14.engine.cleanPa - shared14.competitor.cleanPa)}** under the competitor's own relaxed PA. ` +
      `The competitor's GA edges the engine on Mac only (${pct(mac.competitor.ga)} against ${pct(mac.engine.ga)}) ` +
      'and ties on Apache and OpenStack; on FTA the engine is at or above it on every corpus. ' +
      'Its multi-line entry aggregation leaves 247 HealthApp lines and 4 Android lines without a template of their own. ' +
      `The exact-PA gap is mostly annotation convention: on HDFS the engine scores ${pct(hdfs.engine.pa)} PA against ${pct(hdfs.competitor.pa)}.`,
  ];
  if (overrides.sentence !== undefined) sentences[0] = overrides.sentence;
  return [
    '### An offline non-LLM competitor, measured on the same corpora',
    '',
    '| System | Corpora | GA | PA | FTA | PA (`clean_content`) |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    sentences[0],
  ].join('\n');
}

describe('offlineCompetitorConsistencyMismatches', () => {
  it('accepts an artefact whose macros are the means of its rows', () => {
    expect(offlineCompetitorConsistencyMismatches(ARTIFACT)).toEqual([]);
  });

  it('catches a macro that no longer equals the mean of its rows', () => {
    const stale: OfflineCompetitorArtifact = {
      ...ARTIFACT,
      macro: {
        ...ARTIFACT.macro,
        all16: {
          ...ARTIFACT.macro.all16,
          engine: { ...ARTIFACT.macro.all16.engine, fta: 0.5 },
        },
      },
    };
    const mismatches = offlineCompetitorConsistencyMismatches(stale);
    expect(mismatches.map((item) => item.where)).toContain('offline-competitor: all16 engine fta');
  });
});

describe('offlineCompetitorDocMismatches', () => {
  it('accepts a document whose table and sentences match the artefact', () => {
    expect(offlineCompetitorDocMismatches(documentWith(), ARTIFACT)).toEqual([]);
  });

  it('catches a stale table cell in either system row', () => {
    const { all16 } = ARTIFACT.macro;
    const staleRow = `| **log-parser** | 16 | **${pct(all16.engine.ga)}** | **91.00%** | **${pct(all16.engine.fta)}** | **${pct(all16.engine.cleanPa)}** |`;
    const mismatches = offlineCompetitorDocMismatches(documentWith({ row16: staleRow }), ARTIFACT);
    expect(mismatches.map((item) => item.where)).toContain('log-parser-16 PA');
  });

  it('fails loudly when a table row is missing', () => {
    const document = documentWith().replace(/^\| log-ai-compressor 3\.7\.3 \| 14 \|.*$/m, '');
    const mismatches = offlineCompetitorDocMismatches(document, ARTIFACT);
    expect(mismatches.map((item) => item.where)).toContain(
      'evaluation.md: log-ai-compressor-14 row',
    );
  });

  it('catches a stale delta sentence', () => {
    const document = documentWith({
      sentence:
        "leads by **+99.99pp GA, +0.00pp PA and +0.00pp FTA**, and by **+0.00pp** under the competitor's own relaxed PA. " +
        'Mac only (86.00% against 84.00%) on HDFS the engine scores 100.00% PA against 60.00% ' +
        'leaves 247 HealthApp lines and 4 Android lines without a template of their own',
    });
    const where = offlineCompetitorDocMismatches(document, ARTIFACT).map((item) => item.where);
    expect(where).toContain('evaluation.md: offline competitor GA delta');
    expect(where).toContain('evaluation.md: offline competitor PA delta');
    expect(where).toContain('evaluation.md: offline competitor FTA delta');
    expect(where).toContain('evaluation.md: offline competitor relaxed PA delta');
  });

  it('catches missing or stale per-corpus claims', () => {
    const document = documentWith().replace(
      'on Mac only (86.00% against 84.00%)',
      'on Mac only (80.00% against 84.00%)',
    );
    const where = offlineCompetitorDocMismatches(document, ARTIFACT).map((item) => item.where);
    expect(where).toContain('evaluation.md: offline competitor Mac GA');

    const missing = documentWith().replace(
      /leaves 247 HealthApp lines and 4 Android lines/,
      'leaves 1 HealthApp lines and 2 Android lines',
    );
    const missingWhere = offlineCompetitorDocMismatches(missing, ARTIFACT).map(
      (item) => item.where,
    );
    expect(missingWhere).toContain('evaluation.md: offline competitor HealthApp missing');
    expect(missingWhere).toContain('evaluation.md: offline competitor Android missing');

    const noHdfs = documentWith().replace(
      /on HDFS the engine scores [\d.]+% PA against [\d.]+%/,
      'HDFS omitted',
    );
    const hdfsWhere = offlineCompetitorDocMismatches(noHdfs, ARTIFACT).map((item) => item.where);
    expect(hdfsWhere).toContain('evaluation.md: offline competitor HDFS PA');
  });

  it('reports a missing delta sentence rather than passing silently', () => {
    const document = documentWith({ sentence: 'Nothing about deltas here.' });
    const mismatches = offlineCompetitorDocMismatches(document, ARTIFACT);
    expect(mismatches.map((item) => item.where)).toContain(
      'evaluation.md: offline competitor deltas',
    );
  });

  it('reports a missing HDFS or Mac artefact row', () => {
    const noRows: OfflineCompetitorArtifact = {
      ...ARTIFACT,
      corpora: ARTIFACT.corpora.filter((item) => item.dataset !== 'Mac' && item.dataset !== 'HDFS'),
    };
    const where = offlineCompetitorDocMismatches(documentWith(), noRows).map((item) => item.where);
    expect(where).toContain('evaluation.md: offline competitor Mac GA');
    expect(where).toContain('evaluation.md: offline competitor HDFS PA');
  });
});
