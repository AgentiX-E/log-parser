import { describe, expect, it } from 'vitest';

import { macroOf, wrongByStratum } from './rare-group.js';
import type { TemplateMetrics } from '@agentix-e/log-parser-core';

function metrics(totalLines: number, fta: number): TemplateMetrics {
  return {
    ga: fta,
    fga: fta,
    pa: fta,
    pta: fta,
    rta: fta,
    fta,
    accurateEvents: 0,
    accurateTemplates: 0,
    correctParsedTemplates: 0,
    totalLines,
    groundTruthTemplates: 0,
    parsedTemplates: 0,
  };
}

describe('stratum macro', () => {
  it('ignores a corpus whose stratum has no lines instead of averaging it in as zero', () => {
    // Apache has no rare group at all; counting its empty stratum as 0% FTA turned a
    // ~98% rare reading into ~92% and made the gap look six times larger.
    const rows = [metrics(100, 1), metrics(50, 0.5), metrics(0, 0)];
    expect(macroOf(rows).fta).toBeCloseTo(0.75, 12);
  });

  it('returns zeros when every corpus is empty in the stratum', () => {
    expect(macroOf([metrics(0, 0)]).fta).toBe(0);
  });

  it('averages every populated stratum row equally', () => {
    const rows = [metrics(1, 1), metrics(1000, 0.9), metrics(7, 0.8)];
    expect(macroOf(rows).fta).toBeCloseTo(0.9, 12);
  });
});

describe('wrong lines by stratum', () => {
  it('counts wrong lines against the rarity of their oracle group', () => {
    // Groups: a×2 and b×3 are rare (<5), c×5 is frequent.
    const oracle = ['a', 'a', 'b', 'b', 'b', 'c', 'c', 'c', 'c', 'c'];
    const parsed = ['a', 'x', 'b', 'b', 'y', 'c', 'c', 'z', 'c', 'c'];
    expect(wrongByStratum(oracle, parsed)).toEqual({ rare: 2, frequent: 1 });
  });

  it('reports no wrong lines for aligned input', () => {
    const oracle = ['a', 'a', 'a', 'a', 'a'];
    expect(wrongByStratum(oracle, [...oracle])).toEqual({ rare: 0, frequent: 0 });
  });
});
