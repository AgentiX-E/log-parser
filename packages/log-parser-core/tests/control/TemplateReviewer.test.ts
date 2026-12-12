import { describe, it, expect } from 'vitest';
import {
  TemplateReviewer,
  DEFAULT_REVIEW_CONFIG,
  type ReviewCandidate,
  type TemplateReviewerConfig,
} from '../../src/control/TemplateReviewer.js';
import type { LlmTemplateResult } from '../../src/llm/ILLMProvider.js';

/** The data plane's tokenizer, reduced to the rule review depends on. */
const tokenize = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);

function reviewer(
  overrides: Partial<Omit<TemplateReviewerConfig, 'tokenize'>> = {},
): TemplateReviewer {
  return new TemplateReviewer({ tokenize, ...overrides });
}

function candidate(
  clusterId: number,
  template: string,
  logs: readonly string[] = [],
): ReviewCandidate {
  return { clusterId, template, logs };
}

function answer(template: string, confidence = 0.9): LlmTemplateResult {
  return { template, variables: [], confidence };
}

describe('TemplateReviewer defaults', () => {
  it('is conservative out of the box', () => {
    expect(DEFAULT_REVIEW_CONFIG.minConfidence).toBeGreaterThanOrEqual(0.5);
    expect(DEFAULT_REVIEW_CONFIG.minCoverage).toBeGreaterThanOrEqual(0.9);
    expect(DEFAULT_REVIEW_CONFIG.minClusterSize).toBeGreaterThan(1);
  });
});

describe('TemplateReviewer.select', () => {
  it('drops clusters below the evidence floor', () => {
    const subject = reviewer({ minClusterSize: 3 });
    const kept = subject.select([
      candidate(1, 'a <*>', ['a 1', 'a 2']),
      candidate(2, 'b <*>', ['b 1', 'b 2', 'b 3']),
    ]);

    expect(kept.map((entry) => entry.clusterId)).toStrictEqual([2]);
  });

  it('pays for the largest clusters first', () => {
    const subject = reviewer({ minClusterSize: 1 });
    const kept = subject.select([
      candidate(1, 'a <*>', ['a 1']),
      candidate(2, 'b <*>', ['b 1', 'b 2', 'b 3']),
      candidate(3, 'c <*>', ['c 1', 'c 2']),
    ]);

    expect(kept.map((entry) => entry.clusterId)).toStrictEqual([2, 3, 1]);
  });

  it('breaks ties by cluster id so the order is reproducible', () => {
    const subject = reviewer({ minClusterSize: 1 });
    const kept = subject.select([
      candidate(9, 'a <*>', ['a 1', 'a 2']),
      candidate(3, 'b <*>', ['b 1', 'b 2']),
    ]);

    expect(kept.map((entry) => entry.clusterId)).toStrictEqual([3, 9]);
  });

  it('respects the cluster ceiling', () => {
    const subject = reviewer({ minClusterSize: 1, maxClusters: 2 });
    const kept = subject.select([
      candidate(1, 'a <*>', ['a 1']),
      candidate(2, 'b <*>', ['b 1']),
      candidate(3, 'c <*>', ['c 1']),
    ]);

    expect(kept).toHaveLength(2);
  });

  it('skips clusters a model already produced', () => {
    const subject = reviewer({ minClusterSize: 1 });
    const kept = subject.select(
      [candidate(1, 'a <*>', ['a 1']), candidate(2, 'b <*>', ['b 1'])],
      new Set([1]),
    );

    expect(kept.map((entry) => entry.clusterId)).toStrictEqual([2]);
  });

  it('skips templates with nothing left to adjudicate', () => {
    // Every position is already a placeholder: a model round-trip could only
    // restructure the template, which review refuses anyway.
    const subject = reviewer({ minClusterSize: 1 });
    const kept = subject.select([candidate(1, '<*> <*>', ['a 1'])]);

    expect(kept).toStrictEqual([]);
  });

  it('keeps a template whose literal is attached to a placeholder', () => {
    const subject = reviewer({ minClusterSize: 1 });
    const kept = subject.select([candidate(1, 'core.<*> for <*>', ['core.1 for x'])]);

    expect(kept.map((entry) => entry.clusterId)).toStrictEqual([1]);
  });
});

describe('TemplateReviewer.samples', () => {
  it('returns distinct lines only', () => {
    const subject = reviewer({ samplesPerCluster: 3 });

    const samples = subject.samples(candidate(1, 'a <*>', ['a 1', 'a 1', 'a 2', 'a 2', 'a 3']));

    expect(samples).toStrictEqual(['a 1', 'a 2', 'a 3']);
  });

  it('caps how much evidence travels to the model', () => {
    const subject = reviewer({ samplesPerCluster: 2 });

    expect(subject.samples(candidate(1, 'a <*>', ['a 1', 'a 2', 'a 3']))).toStrictEqual([
      'a 1',
      'a 2',
    ]);
  });
});

describe('TemplateReviewer.coverage', () => {
  it('counts a placeholder position as covered', () => {
    expect(reviewer().coverage('user <*> logged in', ['user alice logged in'])).toBe(1);
  });

  it('requires literal positions to match exactly', () => {
    expect(reviewer().coverage('user root logged in', ['user alice logged in'])).toBe(0);
  });

  it('scores a partial match proportionally', () => {
    const logs = ['user alice logged in', 'user bob signed out'];

    expect(reviewer().coverage('user <*> logged in', logs)).toBe(0.5);
  });

  it('treats a length mismatch as no coverage', () => {
    expect(reviewer().coverage('user <*> logged in', ['user alice'])).toBe(0);
  });

  it('returns zero for empty evidence or an empty template', () => {
    expect(reviewer().coverage('user <*>', [])).toBe(0);
    expect(reviewer().coverage('   ', ['user alice'])).toBe(0);
  });
});

describe('TemplateReviewer.decide', () => {
  const logs = ['user alice logged in', 'user bob logged in'];

  it('accepts an answer that widens a literal and explains every member', () => {
    const decision = reviewer().decide(
      candidate(7, 'user alice logged in', logs),
      answer('user <*> logged in'),
    );

    expect(decision).toStrictEqual({
      clusterId: 7,
      reason: 'accepted',
      template: 'user <*> logged in',
      confidence: 0.9,
      coverage: 1,
    });
  });

  it('rejects an empty answer without inspecting confidence', () => {
    const decision = reviewer().decide(candidate(1, 'user alice', logs), answer('', 0.99));

    expect(decision.reason).toBe('empty');
    expect(decision.template).toBe('user alice');
  });

  it('rejects an answer that changes the token count', () => {
    // The prefix tree is keyed by token count; absorbing a different length would
    // silently move the cluster into another layer.
    const decision = reviewer().decide(
      candidate(1, 'user alice logged in', logs),
      answer('user <*> logged in from <*>'),
    );

    expect(decision.reason).toBe('restructured');
    expect(decision.template).toBe('user alice logged in');
  });

  it('treats a whitespace-only difference as unchanged', () => {
    const decision = reviewer().decide(
      candidate(1, 'user  alice logged in', logs),
      answer('user alice logged in'),
    );

    expect(decision.reason).toBe('unchanged');
  });

  it('rejects an answer below the confidence floor', () => {
    const decision = reviewer({ minConfidence: 0.8 }).decide(
      candidate(1, 'user alice logged in', logs),
      answer('user <*> logged in', 0.4),
    );

    expect(decision.reason).toBe('low-confidence');
  });

  it('rejects an answer that contradicts the cluster members', () => {
    // `user root` cannot explain a cluster whose members say `user alice`.
    const decision = reviewer().decide(
      candidate(1, 'user alice logged in', logs),
      answer('user root logged in'),
    );

    expect(decision.reason).toBe('low-coverage');
    expect(decision.coverage).toBe(0);
  });

  it('measures coverage over the sampled members, not over every member', () => {
    const subject = reviewer({ samplesPerCluster: 1 });
    const decision = subject.decide(
      candidate(1, 'user alice logged in', logs),
      answer('user <*> logged in'),
    );

    expect(decision.coverage).toBe(1);
  });
});
