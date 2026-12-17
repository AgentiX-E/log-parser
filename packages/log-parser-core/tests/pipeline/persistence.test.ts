import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { BatchEchoProvider } from '../support/referenceProvider.js';

describe('LogParserPipeline Persistence', () => {
  const LOGS = [
    'Dec 10 07:07:38 LabSZ sshd[24206]: input_userauth_request: invalid user test9',
    'Dec 10 07:08:24 LabSZ sshd[24206]: Failed password for invalid user test9 from 183.62.39.52 port 6702 ssh2',
    'Dec 10 07:28:50 LabSZ sshd[24250]: Accepted password for root from 183.62.39.52 port 4888 ssh2',
    'Dec 10 07:28:50 LabSZ sshd[24250]: pam_unix(sshd:session): session opened for user root by (uid=0)',
    'Dec 10 07:31:24 LabSZ sshd[24323]: Accepted password for root from 183.62.39.52 port 4617 ssh2',
    'Dec 10 07:32:23 LabSZ sshd[24323]: Received disconnect from 183.62.39.52: 11: disconnected by user',
    'Dec 10 07:39:46 LabSZ sshd[24435]: Invalid user admin from 61.177.172.19',
    'Dec 10 07:39:49 LabSZ sshd[24435]: Failed password for invalid user admin from 61.177.172.19 port 4758 ssh2',
    'Dec 10 07:47:20 LabSZ sshd[24557]: Accepted password for guest from 61.177.172.19 port 6153 ssh2',
    'Dec 10 08:03:41 LabSZ sshd[24673]: Failed password for root from 103.99.0.122 port 31378 ssh2',
    'Dec 10 07:07:38 LabSZ sshd[24206]: input_userauth_request: invalid user bob',
    'Dec 10 07:08:24 LabSZ sshd[24206]: Failed password for invalid user bob from 183.62.39.52 port 6702 ssh2',
    'Dec 10 07:28:50 LabSZ sshd[24250]: Accepted password for admin from 183.62.39.52 port 4888 ssh2',
    'Dec 10 07:32:23 LabSZ sshd[24323]: pam_unix(sshd:session): session closed for user guest',
    'Dec 10 08:03:41 LabSZ sshd[24674]: Received disconnect from 103.99.0.122: 11: Bye Bye',
    'Dec 10 08:04:37 LabSZ sshd[24691]: Invalid user test from 103.99.0.122',
    'Dec 10 08:04:37 LabSZ sshd[24691]: input_userauth_request: invalid user test',
    'Dec 10 07:47:59 LabSZ sshd[24557]: Received disconnect from 61.177.172.19: 11: disconnected by user',
    'Dec 10 07:47:59 LabSZ sshd[24557]: pam_unix(sshd:session): session closed for user guest',
    'Dec 10 07:28:50 LabSZ sshd[24250]: pam_unix(sshd:session): session opened for user admin by (uid=0)',
  ];

  it('round-trip serialize → deserialize produces same template count', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LOGS);

    const saved = pipeline.serializeState();
    const restored = LogParserPipeline.deserialize(saved);
    expect(restored.stats.templateCount).toBeGreaterThan(0);
    expect(restored.stats.templateCount).toBe(pipeline.stats.templateCount);

    const newLogs = ['Brand new unique log message alpha', 'Brand new unique log message beta'];
    restored.parseBatch(newLogs);
    expect(restored.stats.templateCount).toBeGreaterThan(pipeline.stats.templateCount);
  });

  it('restored pipeline continues correctly with new logs', () => {
    const pipeline = new LogParserPipeline();
    const firstHalf = LOGS.slice(0, 10);
    const secondHalf = LOGS.slice(10);

    pipeline.parseBatch(firstHalf);
    const saved = pipeline.serializeState();
    const restored = LogParserPipeline.deserialize(saved);

    const results = restored.parseBatch(secondHalf);
    expect(results.every((r) => !!r.template)).toBe(true);
    expect(restored.stats.totalProcessed).toBe(LOGS.length);
    expect(restored.stats.templateCount).toBeGreaterThan(0);
  });

  it('exportState produces valid serializable object', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LOGS.slice(0, 5));
    const state = pipeline.exportState();

    expect(state.version).toBe('2.1.0');
    expect(state.drainSnapshot).toBeDefined();
    expect(Array.isArray(state.registry)).toBe(true);
    const totals = state.totals as { totalProcessed: number };
    expect(totals.totalProcessed).toBe(5);
  });

  /**
   * Every counter a caller can read has to survive a round trip, or a pipeline that
   * is restored mid-stream reports less work than it did — and a dashboard built on
   * `stats` silently resets to zero while the templates stay.
   */
  it('round-trips every counter it reports', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(LOGS);
    const before = pipeline.stats;

    const restored = LogParserPipeline.deserialize(JSON.stringify(pipeline.exportState()));
    const after = restored.stats;

    for (const key of [
      'totalProcessed',
      'drainHits',
      'drainMisses',
      'batches',
      'frameEnriched',
      'frameRefused',
      'eventsSeparated',
      'adoptedClusters',
      'refusedClusters',
      'providerErrors',
    ] as const) {
      expect(after[key], key).toBe(before[key]);
    }
  });

  it('round-trips the cost it reports', async () => {
    // `costPerThousandLinesUsd` is read from the ledger, and the ledger persists
    // aggregates while dropping per-call records. Restoring therefore has to price
    // from aggregates alone — and the only mix an aggregate knows is the global one.
    // Reading a model's share of the global total as its completion share priced a
    // restored ledger's tokens entirely at the input rate, so a service that
    // restarted reported roughly half the spend it had actually incurred.
    const pricing = { 'reference/unison': { inputPerMillion: 1, outputPerMillion: 4 } };
    const pipeline = new LogParserPipeline({ llmProvider: new BatchEchoProvider(), pricing });
    pipeline.parseBatch(LOGS);
    await pipeline.flush();
    await pipeline.flush();

    const before = pipeline.stats.costPerThousandLinesUsd;
    expect(before).toBeGreaterThan(0);

    const restored = LogParserPipeline.deserialize(pipeline.serializeState(), {
      llmProvider: new BatchEchoProvider(),
      pricing,
    });
    expect(restored.stats.costPerThousandLinesUsd).toBeCloseTo(before!, 9);
  });

  it('continues exactly like an uninterrupted pipeline after a round trip', () => {
    const stream = [
      ...LOGS,
      'connection from 10.0.0.1 (host-a.example.com) at Mon Jan 01 00:00:00 2024',
      'connection from 10.0.0.2 (host-b.example.com) at Mon Jan 02 00:00:01 2024',
      'connection from 10.0.0.3 (host-c.example.com) at Mon Jan 03 00:00:02 2024',
      'user alice logged in from 10.0.1.1',
      'user bob logged in from 10.0.1.2',
      'user carol logged in from 10.0.1.3',
    ];
    const split = 12;
    const original = new LogParserPipeline();
    original.parseBatch(stream.slice(0, split));
    const state = original.exportState();
    expect(Array.isArray(state.clusterLogs)).toBe(true);
    expect(Array.isArray(state.shapeTokens)).toBe(true);
    expect(Array.isArray(state.frameBase)).toBe(true);
    expect(state.registryMetrics).toEqual({
      hits: expect.any(Number),
      lookups: expect.any(Number),
    });

    const restored = LogParserPipeline.deserialize(original.serializeState());
    for (const line of stream.slice(split)) {
      const expected = original.parse(line);
      const actual = restored.parse(line);
      expect(actual.template).toBe(expected.template);
      expect(actual.templateId).toBe(expected.templateId);
      expect(actual.source).toBe(expected.source);
    }
    expect(restored.stats.totalProcessed).toBe(original.stats.totalProcessed);
    expect(restored.stats.drainHits).toBe(original.stats.drainHits);
    expect(restored.stats.literalWidened).toBe(original.stats.literalWidened);
  });

  it('replaces every existing template when importing into a used pipeline', () => {
    const source = new LogParserPipeline();
    source.parseBatch(['alpha one opened', 'beta two opened']);
    const target = new LogParserPipeline();
    target.parseBatch(['gamma three opened', 'delta four opened', 'zulu five opened']);
    expect(target.stats.templateCount).toBeGreaterThan(0);

    target.importState(source.serializeState());

    expect(target.stats.templateCount).toBe(source.stats.templateCount);
    expect(target.match('gamma three opened')).toBeNull();
    expect(target.match('alpha one opened')?.template).toBeDefined();
  });

  it('ignores malformed optional state fields without throwing', () => {
    const source = new LogParserPipeline();
    source.parseBatch(LOGS.slice(0, 6));
    const state = source.exportState();
    const damaged = {
      ...state,
      registry: [null, {}, { id: 'ok', clusterId: 'bad', typedTemplate: 'x' }],
      clusterLogs: [[1, 'not-an-array'], 'junk'],
      shapeTokens: [
        [1, [['ok'], ['bad', 3]]],
        [2, 'nope'],
      ],
      shapeSignatures: [
        [1, ['ok', 4]],
        [2, 'bad'],
      ],
      varianceLedgers: [[1, null], 'junk'],
      claims: [
        [1, { tokens: 'bad', units: [] }],
        [2, { tokens: ['a'], units: [] }],
        [3, { tokens: ['a'], units: [], positions: 'bad' }],
        [4, { tokens: ['a'], units: [], values: [1] }],
        [5, null],
        [6, 'not-an-object'],
      ],
      frameBase: [
        [1, ['a', 2]],
        [2, 'junk'],
        [3, ['ok']],
      ],
      granularity: { samples: 'bad', learnedConfig: { preference: 'invalid' } },
      registryMetrics: { hits: -1, lookups: 0 },
      clusterAlias: [[1], ['a', 'b']],
    };
    const pipeline = new LogParserPipeline();
    expect(() => pipeline.importState(JSON.stringify(damaged))).not.toThrow();
    const nonFinite = JSON.stringify({ ...damaged, totals: { totalProcessed: 5 } }).replace(
      '"units":[]',
      '"units":[1e999]',
    );
    expect(() => pipeline.importState(nonFinite)).not.toThrow();
    expect(pipeline.parse('a fresh line').template).toBeDefined();
    expect(() => pipeline.importState('null')).not.toThrow();
    expect(() => pipeline.importState('[]')).not.toThrow();
  });

  it('keeps registry ids unique after restoring named templates', () => {
    const source = new LogParserPipeline();
    source.parseBatch(['alpha one opened', 'beta two opened']);
    const restored = LogParserPipeline.deserialize(source.serializeState());
    const before = new Set(restored.registry.templates.map((entry) => entry.id));

    restored.parseBatch(['omega three opened']);

    const ids = restored.registry.templates.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => before.has(id))).toHaveLength(before.size);
    expect(restored.match('alpha one opened')?.template).toBeDefined();
    expect(restored.match('omega three opened')?.template).toBeDefined();
  });

  it('round-trips the registry hit counters', () => {
    const source = new LogParserPipeline();
    source.parseBatch(LOGS.slice(0, 8));
    for (const line of LOGS.slice(0, 8)) source.match(line);
    const metrics = source.registry.exportMetrics();
    expect(metrics.lookups).toBeGreaterThan(0);

    const restored = LogParserPipeline.deserialize(source.serializeState());
    expect(restored.registry.exportMetrics()).toEqual(metrics);
    expect(restored.stats.cacheHitRate).toBe(source.stats.cacheHitRate);
  });

  it('round-trips granularity calibration state', () => {
    const source = new LogParserPipeline();
    source.calibrateGranularity(
      Array.from({ length: 32 }, () => ({ log: 'x', expectedTemplate: 'User <*> logged in' })),
    );
    expect(source.granularityConfig?.preference).toBe('balanced');
    const restored = LogParserPipeline.deserialize(source.serializeState());
    expect(restored.granularityConfig).toEqual(source.granularityConfig);
    expect(restored.granularityConfig?.preference).toBe('balanced');
  });

  it('round-trips evidence claims and divergence ledgers through a snapshot', () => {
    const source = new LogParserPipeline();
    source.parseBatch(['a one b', 'a two b']);
    const state = source.exportState() as Record<string, unknown>;
    const ledgerState = {
      current: ['a', '<*>', 'b'],
      quorum: 2,
      maxValues: 4,
      columns: [
        [1, { dissent: 1, values: ['one', 'two'] }],
        [2, { dissent: 1, values: ['b', 'c'] }],
      ],
    };
    state.varianceLedgers = [[1, ledgerState]];
    state.claims = [
      [1, { tokens: ['a', '<*>', 'b'], units: [], positions: [1], values: ['one', 'two'] }],
      [2, { tokens: ['x'], units: [0] }],
    ];

    const restored = LogParserPipeline.deserialize(JSON.stringify(state));
    const out = restored.exportState() as {
      varianceLedgers: unknown[];
      claims: unknown[];
    };
    expect(out.varianceLedgers).toEqual([[1, ledgerState]]);
    expect(out.claims).toEqual([
      [1, { tokens: ['a', '<*>', 'b'], units: [], positions: [1], values: ['one', 'two'] }],
      [2, { tokens: ['x'], units: [0] }],
    ]);
  });

  it('deserialize with empty JSON creates fresh pipeline', () => {
    const pipeline = LogParserPipeline.deserialize('{"version":"1.0.0","totalProcessed":0}');
    const result = pipeline.parseBatch(['new log message'])[0]!;
    expect(result.template).toBeDefined();
  });
});
