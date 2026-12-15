/**
 * The selection seam: the combination the experiment scores highest must be the
 * combination the product ships. This is the machine-checkable form of the claim
 * "best measured configuration == product default", so a drift cannot hide behind
 * a prose table.
 */
import { describe, expect, it } from 'vitest';

import type { SystemResult } from '@agentix-e/log-parser-core';

import {
  costEfficiency,
  isDeliverable,
  rankSystems,
  selectBest,
  assertShippedIsBest,
  DEFAULT_SELECTION,
  type SelectionWeights,
} from './select-best.js';

/** A minimal system result. Only the fields the selector reads are filled. */
function system(
  id: string,
  fta: number,
  tokensPerThousandLines: number,
  extra: Partial<SystemResult> = {},
): SystemResult {
  return {
    system: id,
    label: id,
    family: tokensPerThousandLines === 0 ? 'deterministic' : 'hybrid',
    macro: {
      ga: fta,
      fga: fta,
      pa: fta,
      pta: fta,
      rta: fta,
      fta,
      accurateEvents: 0,
      accurateTemplates: 0,
      correctParsedTemplates: 0,
      groundTruthTemplates: 0,
      parsedTemplates: 0,
      totalLines: 0,
    },
    cost: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      usd: 0,
      tokensPerThousandLines,
      usdPerThousandLines: 0,
      priced: true,
    },
    elapsedMs: 0,
    datasets: [],
    failures: [],
    ...extra,
  };
}

describe('costEfficiency', () => {
  it('is 1 for a zero-token deterministic system and decays with cost', () => {
    expect(costEfficiency(0, 10_000)).toBe(1);
    expect(costEfficiency(10_000, 10_000)).toBeCloseTo(0.5, 6);
    expect(costEfficiency(30_000, 10_000)).toBeCloseTo(0.25, 6);
  });

  it('rejects a non-positive scale instead of dividing by it', () => {
    expect(() => costEfficiency(100, 0)).toThrow(/scale/i);
  });
});

describe('isDeliverable', () => {
  it('excludes the oracle ceiling and any system with a failed dataset', () => {
    expect(isDeliverable(system('engine+oracle', 0.9, 0, { model: 'oracle' }))).toBe(false);
    expect(
      isDeliverable(
        system('broken', 0.99, 0, { failures: [{ dataset: 'HDFS', reason: 'model not found' }] }),
      ),
    ).toBe(false);
  });

  it('keeps deterministic and real-provider hybrid systems', () => {
    expect(isDeliverable(system('engine', 0.82, 0))).toBe(true);
    expect(isDeliverable(system('engine+llm', 0.83, 9_783, { model: 'deepseek-chat' }))).toBe(true);
  });
});

describe('rankSystems', () => {
  const weights: SelectionWeights = { accuracyWeight: 0.7, costWeight: 0.3, costScale: 10_000 };

  it('ranks a higher-accuracy zero-cost engine above a marginal hybrid', () => {
    // The published hybrid readback: +0.3pp FTA for 9,783 tokens/1k lines. When
    // accuracy and cost are normalised together the free engine must win, or the
    // product would be shipping a more expensive combination for noise.
    const ranked = rankSystems(
      [
        system('engine+llm', 0.820973, 9_783, { model: 'deepseek-chat' }),
        system('engine', 0.8176, 0),
      ],
      weights,
    );
    expect(ranked.map((r) => r.id)).toEqual(['engine', 'engine+llm']);
    expect(ranked[0]!.utility).toBeGreaterThan(ranked[1]!.utility);
    expect(ranked[0]!.utility).toBeCloseTo(0.7 * 0.8176 + 0.3 * 1, 6);
  });

  it('drops oracle and failed rows before ranking', () => {
    const ranked = rankSystems(
      [
        system('engine+oracle', 0.99, 0, { model: 'oracle' }),
        system('broken', 0.98, 0, { failures: [{ dataset: 'Mac', reason: 'oops' }] }),
        system('engine', 0.8176, 0),
      ],
      weights,
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.id).toBe('engine');
  });

  it('breaks ties by preferring the lower cost, then lexicographic id', () => {
    const tie = rankSystems([system('zeta', 0.8, 100), system('alpha', 0.8, 100)], weights);
    expect(tie[0]!.id).toBe('alpha');
    const cheaper = rankSystems([system('zeta', 0.8, 100), system('alpha', 0.8, 50)], weights);
    expect(cheaper[0]!.id).toBe('alpha');
  });

  it('throws when no deliverable candidate remains', () => {
    expect(() =>
      rankSystems([system('engine+oracle', 0.9, 0, { model: 'oracle' })], weights),
    ).toThrow(/no deliverable/);
  });
});

describe('selectBest', () => {
  it('returns the top of rankSystems', () => {
    const best = selectBest(
      [system('engine', 0.8176, 0), system('drain', 0.4, 0)],
      DEFAULT_SELECTION,
    );
    expect(best.id).toBe('engine');
  });
});

describe('assertShippedIsBest on the published deterministic figures', () => {
  // Inline the two rows of benchmark/results/deterministic.json rather than reading
  // the file: benchmark/results/ is a generated, gitignored artefact that exists in
  // the SOTA workflow (where `verify:selection` reads it) but not in the quality job
  // that runs this unit test. A unit test that reads a generated file is a
  // local-pass/CI-fail drift waiting to happen. These are the published macro FTA
  // figures; both deterministic systems spend zero tokens.
  const published: SystemResult[] = [
    system('drain-ts-default', 0.4287, 0),
    system('engine', 0.8176, 0),
  ];

  it('the scored winner is the engine the product ships', () => {
    const guard = assertShippedIsBest('engine', published, DEFAULT_SELECTION);
    expect(guard.winner.id).toBe('engine');
    expect(guard.ok).toBe(true);
  });

  it('fails loudly if the shipped id is not the winner', () => {
    expect(() => assertShippedIsBest('drain-ts-default', published, DEFAULT_SELECTION)).toThrow(
      /does not match/,
    );
  });
});
