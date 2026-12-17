import { describe, expect, it } from 'vitest';

import type { CorpusPrediction } from './export-predictions.js';
import {
  buildVarParserProtocolReport,
  processTemplate,
  renderVarParserProtocolMarkdown,
  scoreProtocolTemplates,
} from './varparser-protocol.js';

function corpus(
  dataset: string,
  oracle: readonly string[],
  parsed: readonly string[],
): CorpusPrediction {
  return {
    dataset,
    lines: oracle.map((_, index) => `line ${index}`),
    oracle,
    parsed,
  };
}

const rows = [
  { dataset: 'A', ga: 0.9, pa: 0.9, fta: 0.8 },
  { dataset: 'B', ga: 1, pa: 1, fta: 1 },
];

describe('processTemplate', () => {
  it('rewrites placeholder-bearing tokens and keeps literal tokens with punctuation', () => {
    expect(processTemplate('Notification: 1 (n.leader), <*> (<*>), 0x1 <*> (n.state)')).toBe(
      'Notification: 1 (n.leader), <*> 0x1 <*> (n.state)',
    );
  });

  it('collapses consecutive wildcard tokens into one', () => {
    expect(processTemplate('connection from <*> <*> <*> at <*>:<*>:<*>')).toBe(
      'connection from <*> at <*>',
    );
  });

  it('rewrites labelled variables and drops punctuation-only tokens', () => {
    expect(processTemplate('foo | {number} bar;,')).toBe('foo <*> bar;,');
  });

  it('strips leading and trailing dots and double quotes', () => {
    expect(processTemplate('".foo bar."')).toBe('foo bar');
  });

  it('maps a prefixed placeholder token to a bare wildcard', () => {
    expect(processTemplate('Server environment:<*>=Oracle')).toBe('Server <*>');
  });
});

describe('scoreProtocolTemplates', () => {
  it('scores canonical exact strings and recognises collapsed wildcard runs', () => {
    const oracle = ['connection from <*> (<*>) at <*>:<*>:<*>', 'a <*> <*> b'];
    const parsed = ['connection from <*> (<*>) at <*>', 'a <*> <*> b'];
    const canonical = scoreProtocolTemplates(oracle, parsed, false);
    const protocol = scoreProtocolTemplates(oracle, parsed, true);
    expect(canonical.pa).toBeLessThan(1);
    expect(protocol.pa).toBe(1);
    expect(protocol.fta).toBe(1);
  });
});

describe('buildVarParserProtocolReport', () => {
  it('compares both protocols on the shared corpus subset and records verdicts', () => {
    const report = buildVarParserProtocolReport(
      [
        corpus('A', ['a <*> b'], ['a <*> b']),
        corpus('B', ['x <*> <*> y'], ['x <*> y']),
        corpus('Extra', ['z <*>'], ['z <*>']),
      ],
      rows,
    );
    expect(report.canonical14.pa).toBeCloseTo(0.5, 5);
    expect(report.protocol14.pa).toBe(1);
    expect(report.canonical14.ga).toBe(1);
    expect(report.canonical16.ga).toBe(1);
    expect(report.rows.map((row) => row.dataset)).toEqual(['A', 'B']);
    expect(
      report.verdicts.fta.engine + report.verdicts.fta.varparser + report.verdicts.fta.ties,
    ).toBe(2);
  });

  it('throws when a shared corpus is missing from the predictions', () => {
    expect(() => buildVarParserProtocolReport([corpus('A', ['a'], ['a'])], rows)).toThrow(
      'missing shared corpus B',
    );
  });

  it('throws on duplicate datasets and misaligned columns', () => {
    expect(() =>
      buildVarParserProtocolReport(
        [corpus('A', ['a'], ['a']), corpus('A', ['a'], ['a'])],
        [rows[0]!],
      ),
    ).toThrow('duplicate dataset A');
    expect(() =>
      buildVarParserProtocolReport(
        [{ dataset: 'A', lines: ['l'], oracle: ['a'], parsed: [] }],
        [rows[0]!],
      ),
    ).toThrow('must be aligned');
  });

  it('renders the protocol table and per-corpus rows', () => {
    const report = buildVarParserProtocolReport(
      [corpus('A', ['a <*> b'], ['a <*> b']), corpus('B', ['x <*> <*> y'], ['x <*> y'])],
      rows,
    );
    const markdown = renderVarParserProtocolMarkdown(report);
    expect(markdown).toContain('| Canonical TA-Eval-Rep (exact template strings) | 14 |');
    expect(markdown).toContain(
      '| VarParser-protocol canonicalisation (`process_template`, both columns) | 14 |',
    );
    expect(markdown).toContain(
      '| VarParser Table 1 (published, 14 corpora) | 14 | 92.20% | 92.70% | 82.60% |',
    );
    expect(markdown).toContain('| Corpus | Protocol FTA | VarParser FTA |');
  });
});
