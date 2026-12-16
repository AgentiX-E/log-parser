import { describe, expect, it } from 'vitest';

import { buildPredictionExport } from './export-predictions.js';

describe('buildPredictionExport', () => {
  it('carries every line, oracle template and parsed template in input order', () => {
    const payload = buildPredictionExport({ id: 'engine', label: 'log-parser (Drain only)' }, [
      {
        dataset: 'HDFS',
        lines: ['a 1', 'a 2'],
        oracle: ['a <*>', 'a <*>'],
        parsed: ['a <*>', 'a <*>'],
      },
      {
        dataset: 'Apache',
        lines: ['b x', 'c y'],
        oracle: ['b <*>', 'c <*>'],
        parsed: ['b x', 'c <*>'],
      },
    ]);
    expect(payload.provenance.system).toBe('engine');
    expect(payload.provenance.label).toBe('log-parser (Drain only)');
    expect(payload.provenance.corpora).toBe(2);
    expect(payload.provenance.lines).toBe(4);
    expect(payload.corpora[0]).toEqual({
      dataset: 'HDFS',
      lines: ['a 1', 'a 2'],
      oracle: ['a <*>', 'a <*>'],
      parsed: ['a <*>', 'a <*>'],
    });
    expect(payload.corpora[1]?.parsed).toEqual(['b x', 'c <*>']);
  });

  it('rejects a corpus whose predictive arrays disagree in length', () => {
    expect(() =>
      buildPredictionExport({ id: 'engine', label: 'engine' }, [
        {
          dataset: 'HDFS',
          lines: ['a 1', 'a 2'],
          oracle: ['a <*>', 'a <*>'],
          parsed: ['a <*>'],
        },
      ]),
    ).toThrow(/HDFS/);
  });

  it('rejects duplicate dataset names', () => {
    const row = {
      dataset: 'HDFS',
      lines: ['a 1'],
      oracle: ['a <*>'],
      parsed: ['a <*>'],
    };
    expect(() => buildPredictionExport({ id: 'engine', label: 'engine' }, [row, row])).toThrow(
      /duplicate/,
    );
  });
});
