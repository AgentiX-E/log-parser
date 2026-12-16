import { describe, expect, it } from 'vitest';

import {
  POSITION_ADJUDICATION_SYSTEM_PROMPT,
  buildPositionAdjudicationPrompt,
  isPositionAdjudicator,
  normalizeVariablePositions,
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
