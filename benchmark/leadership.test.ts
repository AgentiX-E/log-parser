import { describe, expect, it } from 'vitest';

import {
  joinCorpusCounts,
  LEADERSHIP_SCALE,
  REFERENCE_POINTS,
  replicationTargets,
  SOTA_LEADERS,
  trainingBasedReferences,
  undisclosedFootnote,
} from './competitors.js';

describe('undisclosedFootnote', () => {
  const footnote = undisclosedFootnote();

  it('derives the corpus counts of published points from the data, not a hardcoded 14', () => {
    // SCOPE is a 16-corpus macro; the five older literature points are 14-corpus.
    // A hardcoded "14-corpus" silently contradicted the 16-corpus SCOPE row.
    const counts = joinCorpusCounts(REFERENCE_POINTS);
    expect(counts).toContain('14');
    expect(counts).toContain('16');
    expect(footnote).toContain(counts);
  });

  it('no longer claims every published point is a 14-corpus macro', () => {
    expect(footnote).not.toContain('Published points are 14-corpus macros');
  });

  it('still names the undisclosed cloud products and our 16-corpus macro', () => {
    expect(footnote).toContain('Splunk');
    expect(footnote).toContain('16-corpus macros');
  });
});

describe('joinCorpusCounts', () => {
  it('renders a single count in singular form', () => {
    expect(joinCorpusCounts([{ corpora: 14 }])).toBe('14-corpus');
  });

  it('renders two counts joined by and', () => {
    expect(joinCorpusCounts([{ corpora: 16 }, { corpora: 14 }])).toBe('14- and 16-corpus');
  });

  it('deduplicates repeated counts', () => {
    expect(joinCorpusCounts([{ corpora: 14 }, { corpora: 14 }, { corpora: 16 }])).toBe(
      '14- and 16-corpus',
    );
  });

  it('skips points with no declared corpus count', () => {
    expect(joinCorpusCounts([{ corpora: undefined }, { corpora: 16 }])).toBe('16-corpus');
  });
});

describe('SOTA leaders on other scales', () => {
  it('records LUNAR and LogBatcher as current per-dataset leaders', () => {
    const names = SOTA_LEADERS.map((leader) => leader.name);
    expect(names).toContain('LUNAR');
    expect(names).toContain('LogBatcher');
  });

  it('marks every leader as a different scale, so none is plotted on our 2k cost axis', () => {
    for (const leader of SOTA_LEADERS) {
      expect(leader.comparableToOur2k).toBe(false);
      expect(leader.primaryUrl).toMatch(/^https:\/\//);
      expect(leader.leaderboardUrl).toMatch(/^https:\/\//);
      expect(leader.note.length).toBeGreaterThan(0);
    }
  });

  it('keeps the leaders disjoint from the cost-axis reference points', () => {
    const plotted = new Set(REFERENCE_POINTS.map((point) => point.name));
    for (const leader of SOTA_LEADERS) {
      expect(plotted.has(leader.name)).toBe(false);
    }
  });

  it('declares the scale our own macro uses so the comparison has a common anchor', () => {
    expect(LEADERSHIP_SCALE.ours).toContain('16');
    expect(LEADERSHIP_SCALE.leaderboard).toContain('SOTA2');
  });

  it('records a citable primary source for LUNAR and LogBatcher, not only the aggregate', () => {
    const lunar = SOTA_LEADERS.find((leader) => leader.name === 'LUNAR');
    const logbatcher = SOTA_LEADERS.find((leader) => leader.name === 'LogBatcher');
    expect(lunar?.primaryUrl).toMatch(/arxiv|github\.com/);
    expect(logbatcher?.primaryUrl).toMatch(/arxiv|github\.com/);
  });
});

describe('replication target boundary (training-free is the target set)', () => {
  it('declares trainingRequired on every leader, so the boundary is data not prose', () => {
    for (const leader of SOTA_LEADERS) {
      expect(typeof leader.trainingRequired).toBe('boolean');
    }
  });

  it('records SemanticLog as a supervised reference now behind the engine', () => {
    // TSE'26, LLaMA2-7B with token-classification fine-tuning: LogHub-2.0
    // FTA 84.4 vs the engine's current 99.16 (16-corpus) / 99.08 (shared 14).
    const semantic = SOTA_LEADERS.find((leader) => leader.name === 'SemanticLog');
    expect(semantic).toBeDefined();
    expect(semantic!.trainingRequired).toBe(true);
    expect(semantic!.note).toContain('84.4');
    expect(semantic!.note).toContain('99.16');
    expect(semantic!.primaryUrl).toMatch(/^https:\/\//);
  });

  it('records LibreLog (TOSEM 2026) as a training-free replication reference', () => {
    const libre = SOTA_LEADERS.find((leader) => leader.name === 'LibreLog');
    expect(libre).toBeDefined();
    expect(libre!.trainingRequired).toBe(false);
    expect(libre!.note).toContain('65.1');
    expect(libre!.primaryUrl).toMatch(/^https:\/\//);
  });

  it('records the 2026 follow-up literature as dated, primary-sourced references', () => {
    const byName = new Map(SOTA_LEADERS.map((leader) => [leader.name, leader]));
    const expected: ReadonlyArray<readonly [string, boolean, string]> = [
      ['DeepParse', true, '97.6'],
      ['EFParser', false, '12.5%'],
      ['MicLog', true, '97.6'],
      ['InferLog', false, '43.02%'],
      ['TRAIL', false, '19%'],
    ];
    for (const [name, trainingRequired, marker] of expected) {
      const leader = byName.get(name);
      expect(leader, `${name} should be in the leader ledger`).toBeDefined();
      expect(leader!.trainingRequired).toBe(trainingRequired);
      expect(leader!.note).toContain(marker);
      expect(leader!.primaryUrl).toMatch(/^https:\/\//);
    }
  });

  it('keeps training-based parsers out of the replication target set', () => {
    const names = replicationTargets().map((leader) => leader.name);
    expect(names).toContain('LUNAR');
    expect(names).toContain('LogBatcher');
    expect(names).not.toContain('SemanticLog');
  });

  it('surfaces training-based pars as references, disjoint from targets', () => {
    const targets = new Set(replicationTargets().map((leader) => leader.name));
    for (const reference of trainingBasedReferences()) {
      expect(reference.trainingRequired).toBe(true);
      expect(targets.has(reference.name)).toBe(false);
    }
  });

  it('partitions the full leader set exactly once (no leader lost or duplicated)', () => {
    const targets = replicationTargets();
    const references = trainingBasedReferences();
    expect(targets.length + references.length).toBe(SOTA_LEADERS.length);
    const all = new Set([...targets, ...references].map((leader) => leader.name));
    expect(all.size).toBe(SOTA_LEADERS.length);
  });
});
