import { describe, expect, it } from 'vitest';

import { REFERENCE_POINTS, SCOPE_LOGHUB2K, tokensPerThousandFromCorpus } from './competitors.js';

describe('tokensPerThousandFromCorpus', () => {
  it('converts an author-reported tokens-per-corpus figure to tokens per 1k lines', () => {
    // SCOPE reports 24,079.7 LLM tokens averaged over 2,000-line corpora.
    expect(tokensPerThousandFromCorpus(24079.7, 2000)).toBeCloseTo(12039.85, 2);
  });

  it('rejects a non-positive corpus size instead of dividing by zero', () => {
    expect(() => tokensPerThousandFromCorpus(100, 0)).toThrow();
    expect(() => tokensPerThousandFromCorpus(100, -1)).toThrow();
  });
});

describe('published reference points', () => {
  const scope = REFERENCE_POINTS.find((point) => point.name === 'SCOPE');

  it('includes SCOPE, a 2026 log parser with a first-party 2k result', () => {
    expect(scope).toBeDefined();
  });

  it('gives SCOPE a citable first-party source, not a leaderboard aggregate', () => {
    expect(scope?.url).toContain('github.com/Fan-Dongyi/scopeLog');
  });

  it('labels SCOPE as an open-source, self-hosted system', () => {
    expect(scope?.kind).toBe('open-source');
  });

  it('discloses SCOPE token cost so the cost axis has a real adversary', () => {
    expect(scope?.tokensPerThousandLines).not.toBeNull();
    expect(scope?.tokensPerThousandLines).toBeCloseTo(
      tokensPerThousandFromCorpus(SCOPE_LOGHUB2K.avgTokensPerCorpus, SCOPE_LOGHUB2K.linesPerCorpus),
      2,
    );
  });

  it('has at least one cost-disclosing competitor on the measured axis', () => {
    const disclosed = REFERENCE_POINTS.filter((point) => point.tokensPerThousandLines !== null);
    expect(disclosed.length).toBeGreaterThan(0);
  });

  it('keeps the older literature points in the not-disclosed gutter', () => {
    for (const name of ['LILAC', 'LogPPT', 'UniParser', 'Drain', 'AEL']) {
      expect(
        REFERENCE_POINTS.find((point) => point.name === name)?.tokensPerThousandLines,
      ).toBeNull();
    }
  });

  it('records SCOPE metrics in [0,1] at the same 2k scale this harness scores', () => {
    for (const value of [scope?.fta, scope?.ga, scope?.pa]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(scope?.fta).toBeCloseTo(0.7682, 4);
    expect(scope?.ga).toBeCloseTo(0.9901, 4);
    expect(scope?.pa).toBeCloseTo(0.9174, 4);
  });

  it('names unique systems and cites a source for every point', () => {
    const names = REFERENCE_POINTS.map((point) => point.name);
    expect(new Set(names).size).toBe(names.length);
    for (const point of REFERENCE_POINTS) {
      expect(point.url).toMatch(/^https:\/\//);
      expect(point.note).toBeDefined();
      expect(point.note!.length).toBeGreaterThan(0);
    }
  });
});
