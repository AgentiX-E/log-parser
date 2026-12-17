import { describe, expect, it } from 'vitest';

import type { IPositionAdjudicator } from '@agentix-e/log-parser-core';
import { computeTemplateMetrics } from '@agentix-e/log-parser-core';
import {
  SEMANTIC_FTA_TARGET,
  SHARED_14,
  applyFamilyDecisions,
  buildPositionRequests,
  judgeFamilies,
  macroOver,
  renderSemanticReport,
  scoreCorpora,
  selectAuditedFamilies,
  selectBlindFamilies,
  selectFamilies,
  selectRareFamilies,
  selectWrongFamilies,
  summarizeRun,
  type PositionFamily,
  type SemanticCorpus,
} from './semantic-judge.js';

function corpus(overrides: Partial<SemanticCorpus> = {}): SemanticCorpus {
  return {
    dataset: 'Tiny',
    lines: ['Changing view acls to: yarn,curi', 'Changing modify acls to: yarn,curi'],
    oracle: ['Changing view acls to: <*>', 'Changing modify acls to: <*>'],
    parsed: ['Changing <*> acls to: yarn,curi', 'Changing <*> acls to: yarn,curi'],
    ...overrides,
  };
}

describe('selectWrongFamilies', () => {
  it('selects wrong aligned families and counts skipped ones', () => {
    const selection = selectWrongFamilies(
      corpus({
        lines: ['Changing view acls to: yarn,curi', 'Changing modify acls to: yarn,curi'],
        parsed: ['Changing <*> acls to: yarn,curi', 'Changing <*> acls to: yarn,curi'],
      }),
    );
    expect(selection.wrongFamilies).toBe(1);
    expect(selection.ineligibleFamilies).toBe(0);
    expect(selection.families).toHaveLength(1);
    expect(selection.families[0]!.lineIndexes).toEqual([0, 1]);
    expect(selection.families[0]!.samples).toHaveLength(2);
  });

  it('skips groups whose template has no wrong line', () => {
    const selection = selectWrongFamilies(
      corpus({
        lines: ['Server started'],
        oracle: ['Server started'],
        parsed: ['Server started'],
      }),
    );
    expect(selection.wrongFamilies).toBe(0);
    expect(selection.families).toEqual([]);
  });

  it('skips embedded placeholders and width mismatches', () => {
    const selection = selectWrongFamilies(
      corpus({
        dataset: 'Mixed',
        lines: ['Server environment:<*>=Oracle Corporation', 'Server up now'],
        oracle: ['Server environment:<*>', 'Server environment:<*>'],
        parsed: ['Server environment:<*>=Oracle Corporation', 'Server <*>'],
      }),
    );
    expect(selection.wrongFamilies).toBe(2);
    expect(selection.ineligibleFamilies).toBe(2);
    expect(selection.families).toEqual([]);
  });

  it('caps distinct samples at three and skips duplicates', () => {
    const selection = selectWrongFamilies(
      corpus({
        lines: ['a x b', 'a x b', 'a y b', 'a z b', 'a w b'],
        oracle: ['a <*> b', 'a <*> b', 'a <*> b', 'a <*> b', 'a <*> b'],
        parsed: ['a <*> b', 'a <*> b', 'a <*> b', 'a <*> b', 'a <*> b'],
      }),
    );
    // Already oracle-correct: no wrong families.
    expect(selection.families).toEqual([]);

    const wrong = selectWrongFamilies(
      corpus({
        lines: ['a x b', 'a x b', 'a y b', 'a z b', 'a w b'],
        oracle: ['a x <*>', 'a x <*>', 'a y <*>', 'a z <*>', 'a w <*>'],
        parsed: ['a <*> b', 'a <*> b', 'a <*> b', 'a <*> b', 'a <*> b'],
      }),
    );
    expect(wrong.families[0]!.samples).toEqual(['a x b', 'a y b', 'a z b']);
  });
});

describe('selectBlindFamilies', () => {
  it('includes correct families and reports total counts without reading the oracle', () => {
    const input = corpus({
      lines: ['Server started', 'Changing view acls to: yarn,curi'],
      oracle: ['Server started', 'Changing view acls to: <*>'],
      parsed: ['Server started', 'Changing <*> acls to: yarn,curi'],
    });
    const blind = selectBlindFamilies(input);
    expect(blind.totalFamilies).toBe(2);
    expect(blind.wrongFamilies).toBe(1);
    expect(blind.ineligibleFamilies).toBe(0);
    expect(blind.families.map((family) => family.template)).toEqual([
      'Server started',
      'Changing <*> acls to: yarn,curi',
    ]);
    expect(selectFamilies(input, 'probe').families).toHaveLength(1);
  });
});

describe('selectRareFamilies', () => {
  it('keeps low-evidence families below the limit and excludes frequent ones', () => {
    const input = corpus({
      lines: ['a b c', 'a b c', 'a b c', 'a b c', 'x one y', 'x two y'],
      oracle: ['a b c', 'a b c', 'a b c', 'a b c', 'x <*> y', 'x <*> y'],
      parsed: ['a b c', 'a b c', 'a b c', 'a b c', 'x <*> y', 'x <*> y'],
    });
    const rare = selectRareFamilies(input);
    expect(rare.families).toHaveLength(1);
    expect(rare.families[0]!.template).toBe('x <*> y');
    expect(rare.wrongFamilies).toBe(0);
  });
});

describe('selectAuditedFamilies', () => {
  it('keeps only the audited family indexes and preserves totals', () => {
    const input = corpus({
      lines: ['a one b', 'a two b', 'c three d'],
      oracle: ['a <*> b', 'a <*> b', 'c <*> d'],
      parsed: ['a one b', 'a two b', 'c <*> d'],
    });
    const blind = selectBlindFamilies(input);
    expect(blind.families.map((family) => family.template)).toEqual([
      'a one b',
      'a two b',
      'c <*> d',
    ]);
    const audited = selectAuditedFamilies(blind, [0, 99, -1, 0]);
    expect(audited.families.map((family) => family.template)).toEqual(['a one b']);
    expect(audited.totalFamilies).toBe(blind.totalFamilies);
    expect(audited.wrongFamilies).toBe(blind.wrongFamilies);
    expect(audited.ineligibleFamilies).toBe(blind.ineligibleFamilies);
  });
});

describe('buildPositionRequests', () => {
  it('passes template and samples per family', () => {
    const family: PositionFamily = {
      dataset: 'Tiny',
      template: 'Server <*>',
      lineIndexes: [0],
      samples: ['Server up'],
    };
    expect(buildPositionRequests([family])).toEqual([
      { template: 'Server <*>', samples: ['Server up'] },
    ]);
  });
});

describe('applyFamilyDecisions', () => {
  const family: PositionFamily = {
    dataset: 'Spark',
    template: 'Changing <*> acls to: yarn,curi',
    lineIndexes: [0, 1],
    samples: ['Changing view acls to: yarn,curi', 'Changing modify acls to: yarn,curi'],
  };
  const lines = ['Changing view acls to: yarn,curi', 'Changing modify acls to: yarn,curi'];

  it('masks variables and splits constant placeholders by member spelling', () => {
    const result = applyFamilyDecisions(family, lines, [1, 4]);
    expect(result.templates.get(0)).toBe('Changing <*> acls to: <*>');
    expect(result.templates.get(1)).toBe('Changing <*> acls to: <*>');
    expect(result.changed).toBe(2);

    // Constant at the placeholder restores each line's own token; literal position 4 stays.
    const split = applyFamilyDecisions(family, lines, []);
    expect(split.templates.get(0)).toBe('Changing view acls to: yarn,curi');
    expect(split.templates.get(1)).toBe('Changing modify acls to: yarn,curi');
    expect(split.changed).toBe(2);
  });

  it('reports no change when decisions reproduce the current template', () => {
    const steady: PositionFamily = {
      dataset: 'Tiny',
      template: 'Server <*>',
      lineIndexes: [0],
      samples: ['Server up'],
    };
    const result = applyFamilyDecisions(steady, ['Server up'], [1]);
    expect(result.templates.get(0)).toBe('Server <*>');
    expect(result.changed).toBe(0);
  });

  it('keeps the original template for a line whose width disagrees', () => {
    const result = applyFamilyDecisions(
      family,
      ['short line', 'Changing modify acls to: yarn,x'],
      [4],
    );
    expect(result.templates.get(0)).toBe(family.template);
    expect(result.templates.get(1)).toBe('Changing modify acls to: <*>');
  });
});

describe('macroOver and scoring', () => {
  it('averages all rows or only the named subset', () => {
    const rows = [
      { dataset: 'A', metrics: { ga: 1, pa: 1, fta: 1 } as never },
      { dataset: 'B', metrics: { ga: 0, pa: 0, fta: 0 } as never },
    ];
    expect(macroOver(rows)).toEqual({ ga: 0.5, pa: 0.5, fta: 0.5 });
    expect(macroOver(rows, ['B'])).toEqual({ ga: 0, pa: 0, fta: 0 });
    expect(macroOver([], ['B'])).toEqual({ ga: 0, pa: 0, fta: 0 });
  });

  it('scores before and after templates and counts edits', () => {
    const input = corpus();
    const selection = selectWrongFamilies(input);
    const scores = scoreCorpora([input], [selection], [{ variablePositions: [4] }]);
    expect(scores[0]!.before.fta).toBeLessThan(scores[0]!.after.fta);
    expect(scores[0]!.after.fta).toBe(1);
    expect(scores[0]!.editedFamilies).toBe(1);
    expect(scores[0]!.changedLines).toBe(2);
    expect(scores[0]!.wrongFamilies).toBe(1);
    expect(scores[0]!.eligibleFamilies).toBe(1);
  });

  it('records which positions changed each edited family and the distinct templates it produced', () => {
    const input = corpus();
    const selection = selectWrongFamilies(input);
    const scores = scoreCorpora([input], [selection], [{ variablePositions: [4] }]);
    expect(scores[0]!.edits).toHaveLength(1);
    expect(scores[0]!.edits![0]).toEqual({
      template: 'Changing <*> acls to: yarn,curi',
      variables: [4],
      changedLines: 2,
      after: ['Changing view acls to: <*>', 'Changing modify acls to: <*>'],
    });
  });

  it('omits the edits list when a family keeps its template', () => {
    const input = corpus({
      lines: ['Server started'],
      oracle: ['Server started'],
      parsed: ['Server started'],
    });
    const selection = selectBlindFamilies(input);
    const scores = scoreCorpora([input], [selection], [{ variablePositions: [] }]);
    expect(scores[0]!.editedFamilies).toBe(0);
    expect(scores[0]!.edits).toEqual([]);
  });

  it('falls back to an empty decision when fewer answers than families exist', () => {
    const input = corpus();
    const selection = selectWrongFamilies(input);
    const scores = scoreCorpora([input], [selection], []);
    expect(scores[0]!.changedLines).toBeGreaterThan(0);
    expect(scores[0]!.editedFamilies).toBe(1);
  });
});

describe('judgeFamilies', () => {
  const families: PositionFamily[] = [
    { dataset: 'A', template: 'a <*>', lineIndexes: [0], samples: ['a 1'] },
    { dataset: 'B', template: 'b <*>', lineIndexes: [0], samples: ['b 2'] },
    { dataset: 'C', template: 'c <*>', lineIndexes: [0], samples: ['c 3'] },
  ];

  it('batches requests and accumulates usage, filling missing answers with empty lists', async () => {
    const calls: number[] = [];
    const adjudicator: IPositionAdjudicator = {
      modelId: 'fake/judge',
      async adjudicatePositions(requests) {
        calls.push(requests.length);
        return {
          results:
            requests.length === 2
              ? [{ variablePositions: [1] }]
              : [{ variablePositions: [0] }, { variablePositions: [1] }],
          usage: { promptTokens: 10, completionTokens: 2 },
        };
      },
    };
    const judged = await judgeFamilies(adjudicator, families, { batchSize: 2 });
    expect(calls).toEqual([2, 1]);
    expect(judged.calls).toBe(2);
    expect(judged.promptTokens).toBe(20);
    expect(judged.completionTokens).toBe(4);
    expect(judged.decisions).toHaveLength(3);
    expect(judged.decisions[0]).toEqual({ variablePositions: [1] });
    expect(judged.decisions[1]).toEqual({ variablePositions: [] });
    expect(judged.decisions[2]).toEqual({ variablePositions: [0] });
  });

  it('handles an empty family list and missing usage with defaults', async () => {
    let called = 0;
    const adjudicator: IPositionAdjudicator = {
      modelId: 'fake/judge',
      async adjudicatePositions() {
        called += 1;
        return { results: [] };
      },
    };
    const empty = await judgeFamilies(adjudicator, []);
    expect(empty).toEqual({ decisions: [], promptTokens: 0, completionTokens: 0, calls: 0 });
    expect(called).toBe(0);

    const single = await judgeFamilies(adjudicator, [families[0]!]);
    expect(single.decisions).toEqual([{ variablePositions: [] }]);
    expect(single.promptTokens).toBe(0);
  });
});

describe('summarizeRun and renderSemanticReport', () => {
  const input = corpus({ dataset: 'HDFS' });
  const before = computeTemplateMetrics(input.oracle, input.parsed);
  const after = computeTemplateMetrics(input.oracle, input.oracle);
  const scores = [
    {
      dataset: 'HDFS',
      before,
      after,
      wrongFamilies: 1,
      eligibleFamilies: 1,
      editedFamilies: 1,
      changedLines: 2,
    },
  ];

  it('computes macro summaries, cost and the target flag', () => {
    const report = summarizeRun('deepseek/deepseek-chat', 1, scores, {
      promptTokens: 100,
      completionTokens: 20,
      calls: 1,
    });
    expect(report.macro16.before.fta).toBeCloseTo(before.fta);
    expect(report.macro16.after.fta).toBeCloseTo(1);
    expect(report.macro14.before.fta).toBeCloseTo(before.fta);
    expect(report.usage.totalLines).toBe(2000);
    expect(report.usage.priced).toBe(true);
    expect(report.clearsTarget).toBe(true);
    expect(SHARED_14).toHaveLength(14);
    expect(SEMANTIC_FTA_TARGET).toBeCloseTo(0.835);

    const low = summarizeRun('unpriced/model', 2, scores, {
      promptTokens: 10,
      completionTokens: 2,
      calls: 1,
    });
    expect(low.usage.priced).toBe(false);
  });

  it('renders a markdown table and an empty-run notice', () => {
    const report = summarizeRun('deepseek/deepseek-chat', 1, scores, {
      promptTokens: 100,
      completionTokens: 20,
      calls: 1,
    });
    const markdown = renderSemanticReport('deepseek/deepseek-chat', [report]);
    expect(markdown).toContain('# Semantic position adjudication');
    expect(markdown).toContain('| HDFS | 1 | 1 | 1 | 2 |');
    expect(markdown).toContain('clears 83.5');
    expect(markdown).toContain('Calls: 1');
    expect(renderSemanticReport('x', [])).toContain('No runs recorded');
    expect(renderSemanticReport('x', [report], 'blind')).toContain('without the oracle');
    expect(renderSemanticReport('x', [report], 'rare')).toContain('at most 3 times');
    expect(renderSemanticReport('x', [report], 'convention')).toContain(
      'whole-corpus template audit',
    );
  });

  it('renders an edited-families section only when edits exist', () => {
    const withEdits = [
      {
        ...scores[0]!,
        edits: [
          {
            template: 'a | b <*>',
            variables: [2],
            changedLines: 1,
            after: ['a | b <*>'],
          },
        ],
      },
    ];
    const report = summarizeRun('deepseek/deepseek-chat', 1, withEdits, {
      promptTokens: 100,
      completionTokens: 20,
      calls: 1,
    });
    const markdown = renderSemanticReport('deepseek/deepseek-chat', [report]);
    expect(markdown).toContain('## Edited families (first run)');
    expect(markdown).toContain('| HDFS | 1 | 2 | a \\| b <*> | a \\| b <*> |');

    const withBackslash = [
      {
        ...scores[0]!,
        edits: [
          {
            template: 'path C:\\logs | tail',
            variables: [2],
            changedLines: 1,
            after: ['path C:\\logs | tail'],
          },
        ],
      },
    ];
    const escaped = renderSemanticReport('deepseek/deepseek-chat', [
      summarizeRun('deepseek/deepseek-chat', 1, withBackslash, {
        promptTokens: 1,
        completionTokens: 1,
        calls: 1,
      }),
    ]);
    expect(escaped).toContain(
      '| HDFS | 1 | 2 | path C:\\\\logs \\| tail | path C:\\\\logs \\| tail |',
    );
    const plain = summarizeRun('deepseek/deepseek-chat', 1, scores, {
      promptTokens: 100,
      completionTokens: 20,
      calls: 1,
    });
    expect(renderSemanticReport('deepseek/deepseek-chat', [plain])).not.toContain(
      'Edited families',
    );
  });
});
