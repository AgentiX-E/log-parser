import { describe, expect, it } from 'vitest';

import {
  CONVENTION_AUDIT_SYSTEM_PROMPT,
  MAX_CONVENTION_SUSPECTS,
  POSITION_ADJUDICATION_SYSTEM_PROMPT,
  buildConventionAuditPrompt,
  buildPositionAdjudicationPrompt,
  isCorpusConventionAuditor,
  isPositionAdjudicator,
  normalizeSuspectIndices,
  normalizeVariablePositions,
  type CorpusConventionAuditResponse,
  type ICorpusConventionAuditor,
  type IPositionAdjudicator,
  type PositionAdjudicationRequest,
} from '../../src/llm/PositionAdjudicator.js';

const adjudicator: IPositionAdjudicator = {
  modelId: 'test/judge',
  adjudicatePositions: async (requests) => ({
    results: requests.map(() => ({ variablePositions: [] })),
  }),
};

describe('isPositionAdjudicator', () => {
  it('accepts an object with adjudicatePositions', () => {
    expect(isPositionAdjudicator(adjudicator)).toBe(true);
  });

  it('rejects non-objects and objects without the method', () => {
    expect(isPositionAdjudicator(null)).toBe(false);
    expect(isPositionAdjudicator('judge')).toBe(false);
    expect(isPositionAdjudicator({ modelId: 'm' })).toBe(false);
    expect(isPositionAdjudicator({ adjudicatePositions: 'nope' })).toBe(false);
  });
});

describe('buildPositionAdjudicationPrompt', () => {
  const requests: readonly PositionAdjudicationRequest[] = [
    {
      template: 'Changing <*> acls to: yarn,curi',
      samples: ['Changing view acls to: yarn,curi', 'Changing modify acls to: yarn,curi'],
    },
  ];

  it('numbers every template token so a decision can name one index', () => {
    const prompt = buildPositionAdjudicationPrompt(requests);
    expect(prompt).toContain('[0] Changing');
    expect(prompt).toContain('[1] <*>');
    expect(prompt).toContain('[4] yarn,curi');
    expect(prompt).toContain('### Request 0');
    expect(prompt).toContain('[1] Changing view acls to: yarn,curi');
  });

  it('states the output contract and the request count', () => {
    const prompt = buildPositionAdjudicationPrompt(requests);
    expect(prompt).toContain('The input contains 1 request');
    expect(prompt).toContain('"variables":[1,3]');
    expect(prompt).toMatch(/Every request id must appear exactly once/);
    expect(POSITION_ADJUDICATION_SYSTEM_PROMPT).toMatch(/constant|variable/i);
  });

  it('normalises whitespace and marks a request with no examples', () => {
    const prompt = buildPositionAdjudicationPrompt([{ template: '  Server   <*>  ', samples: [] }]);
    expect(prompt).toContain('[0] Server [1] <*>');
    expect(prompt).toContain('(no examples)');
  });

  it('handles an empty request list', () => {
    const prompt = buildPositionAdjudicationPrompt([]);
    expect(prompt).toContain('The input contains 0 request');
    expect(prompt).not.toContain('### Request');
  });
});

describe('normalizeVariablePositions', () => {
  it('drops non-integers, out-of-range values and duplicates, and sorts', () => {
    expect(normalizeVariablePositions([3, 1, 3, -1, 9, 1.5, Number.NaN], 5)).toEqual([1, 3]);
  });

  it('returns an empty list for an empty template', () => {
    expect(normalizeVariablePositions([0, 1], 0)).toEqual([]);
  });
});

const auditor: ICorpusConventionAuditor = {
  modelId: 'test/auditor',
  auditConventions: async (templates): Promise<CorpusConventionAuditResponse> => ({
    suspectIndices: [0, templates.length],
  }),
};

describe('isCorpusConventionAuditor', () => {
  it('accepts an object with auditConventions and rejects partials', () => {
    expect(isCorpusConventionAuditor(auditor)).toBe(true);
    expect(isCorpusConventionAuditor(null)).toBe(false);
    expect(isCorpusConventionAuditor('auditor')).toBe(false);
    expect(isCorpusConventionAuditor({ modelId: 'm' })).toBe(false);
    expect(isCorpusConventionAuditor({ auditConventions: 'nope' })).toBe(false);
  });
});

describe('buildConventionAuditPrompt', () => {
  it('numbers every template and states the output contract', () => {
    const prompt = buildConventionAuditPrompt(['Server <*>', 'Changing <*> acls']);
    expect(prompt).toContain('The corpus has 2 templates');
    expect(prompt).toContain('[0] Server <*>');
    expect(prompt).toContain('[1] Changing <*> acls');
    expect(prompt).toContain('Respond with JSON');
    expect(CONVENTION_AUDIT_SYSTEM_PROMPT).toContain(String(MAX_CONVENTION_SUSPECTS));
  });

  it('handles a one-template corpus with singular wording', () => {
    expect(buildConventionAuditPrompt(['only'])).toContain('The corpus has 1 template.');
  });
});

describe('normalizeSuspectIndices', () => {
  it('drops non-integers, out-of-range and duplicate indexes and sorts', () => {
    expect(normalizeSuspectIndices([2, 0, 2, -1, 7, 1.5, Number.NaN], 3)).toEqual([0, 2]);
  });
});
