import { describe, expect, it } from 'vitest';

import {
  CategoryClassifier,
  BUILTIN_CATEGORY_RULES,
} from '../../src/classification/CategoryClassifier';

const classifier = new CategoryClassifier();

describe('CategoryClassifier — built-in taxonomy', () => {
  it.each([
    ['system', 'kernel: Out of memory: Kill process 4242 (java) - oom-killer triggered'],
    ['network', 'Failed to connect to 10.0.0.5:2181: Connection refused (tcp)'],
    [
      'storage',
      'DataNode: DiskErrorException: could not read from volume /dev/sdb1: Input/output error',
    ],
    ['database', 'ERROR: deadlock detected while acquiring transaction lock on table orders'],
    ['security', 'authentication failure for user root; permission denied for /etc/shadow'],
    ['performance', 'GET /api/orders took 1234ms (p99 latency 2.1s)'],
    ['lifecycle', 'Application started on port 8080; listening for connections'],
    [
      'application',
      'NullPointerException at com.example.OrderService.checkout(OrderService.java:42)',
    ],
  ])('classifies a %s line', (category, line) => {
    const verdict = classifier.classify(line);
    expect(verdict.category).toBe(category);
    expect(verdict.confidence).toBeGreaterThan(0);
    expect(verdict.evidence.length).toBeGreaterThan(0);
  });

  it('returns unknown when no rule fires', () => {
    const verdict = classifier.classify('the quick brown fox jumps over the lazy dog');
    expect(verdict).toEqual({
      category: 'unknown',
      confidence: 0,
      evidence: [],
      scores: new Map(),
      alternatives: [],
    });
  });

  it('prefers the category with more independent evidence', () => {
    // Two words point at storage, four at system: evidence count, not luck.
    const verdict = classifier.classify(
      'kernel: out of memory, cpu stalled, swap exhausted while mounting volume',
    );
    expect(verdict.category).toBe('system');
    expect(verdict.scores.get('system')!).toBeGreaterThan(verdict.scores.get('storage')!);
  });

  it('reports every category that scored, best first', () => {
    const verdict = classifier.classify('database connection refused during transaction commit');
    const ranked = [...verdict.scores.entries()].sort((a, b) => b[1] - a[1]);
    expect(ranked[0]?.[0]).toBe('database');
    expect(verdict.alternatives.map((a) => a.category)).toEqual(
      ranked.slice(1).map(([category]) => category),
    );
    expect(verdict.alternatives.every((a) => a.score > 0)).toBe(true);
  });

  it('is deterministic and side-effect free', () => {
    const line = 'ERROR: deadlock detected while acquiring transaction lock on table orders';
    const first = classifier.classify(line);
    const second = classifier.classify(line);
    expect(second).toEqual(first);
  });

  it('keeps confidence inside (0, 1]', () => {
    for (const line of [
      'kernel panic',
      'kernel panic: out of memory, cpu halted, swap exhausted',
      'invoice',
    ]) {
      const { confidence } = classifier.classify(line);
      expect(confidence).toBeGreaterThan(0);
      expect(confidence).toBeLessThanOrEqual(1);
    }
  });
});

describe('CategoryClassifier — extension', () => {
  const billing = [{ category: 'billing', patterns: [/\binvoice\b/i, /\bchargeback\b/i] }] as const;

  it('adds a domain category', () => {
    const extended = classifier.extend(billing);
    expect(extended.classify('chargeback filed for invoice 42').category).toBe('billing');
  });

  it('lets an extension win a tie against a built-in rule', () => {
    // `invoice` also matches the built-in application vocabulary; the user rule
    // takes precedence because extension rules are registered first.
    const extended = classifier.extend(billing);
    expect(classifier.classify('invoice 42 generated').category).toBe('application');
    expect(extended.classify('invoice 42 generated').category).toBe('billing');
  });

  it('does not mutate the receiving classifier', () => {
    const extended = classifier.extend(billing);
    expect(extended).not.toBe(classifier);
    expect(classifier.classify('invoice 42 generated').category).toBe('application');
    expect(classifier.categories).not.toContain('billing');
    expect(extended.categories).toContain('application');
  });

  it('can run without the built-in taxonomy', () => {
    const only = new CategoryClassifier({ includeBuiltins: false, rules: billing });
    expect(only.classify('chargeback filed for invoice 42').category).toBe('billing');
    expect(only.classify('kernel panic: out of memory').category).toBe('unknown');
    expect(only.categories).toEqual(['billing']);
  });

  it('honours an explicit priority on equal evidence', () => {
    const rules = [
      { category: 'first', patterns: [/\bfoo\b/], priority: 1 },
      { category: 'second', patterns: [/\bfoo\b/], priority: 2 },
    ];
    const custom = new CategoryClassifier({ includeBuiltins: false, rules });
    expect(custom.classify('foo').category).toBe('second');
  });

  it('counts weighted evidence', () => {
    const rules = [
      { category: 'light', patterns: [/\bfoo\b/], weight: 1 },
      { category: 'heavy', patterns: [/\bbar\b/], weight: 3 },
    ];
    const custom = new CategoryClassifier({ includeBuiltins: false, rules });
    expect(custom.classify('foo bar').category).toBe('heavy');
    expect(custom.classify('foo bar').scores.get('heavy')).toBe(3);
  });

  it('ignores a rule with no patterns and rejects an empty category name', () => {
    const custom = new CategoryClassifier({
      includeBuiltins: false,
      rules: [
        { category: 'empty', patterns: [] },
        { category: 'ok', patterns: [/\bx\b/] },
      ],
    });
    expect(custom.categories).toEqual(['ok']);
    expect(
      () => new CategoryClassifier({ rules: [{ category: '  ', patterns: [/\bx\b/] }] }),
    ).toThrow(/category/i);
  });

  it('accumulates several rules that share one category', () => {
    const custom = new CategoryClassifier({
      includeBuiltins: false,
      rules: [
        { category: 'ops', patterns: [/\bdeploy\b/], priority: 1 },
        { category: 'ops', patterns: [/\brestart\b/], priority: 5 },
      ],
    });
    const verdict = custom.classify('deploy then restart');
    expect(verdict.category).toBe('ops');
    expect(verdict.scores.get('ops')).toBe(2);
    expect(custom.categories).toEqual(['ops', 'ops']);
  });

  it('rejects a non-positive weight', () => {
    const invalid = [{ category: 'x', patterns: [/\bx\b/], weight: 0 }];
    expect(() => new CategoryClassifier({ rules: invalid })).toThrow(/positive weight/);
  });

  it('applies a minimum evidence threshold', () => {
    const strict = new CategoryClassifier({ minScore: 2 });
    expect(strict.classify('kernel panic').category).toBe('unknown');
    expect(strict.classify('kernel panic: out of memory').category).toBe('system');
  });

  it('caps multi-label output', () => {
    const verdict = classifier.classify(
      'database transaction commit failed: connection timeout on query',
      { maxCategories: 1 },
    );
    expect(verdict.alternatives).toHaveLength(0);
  });

  it('exposes the rules it will apply', () => {
    expect(classifier.categories).toContain('security');
    expect(BUILTIN_CATEGORY_RULES.length).toBe(classifier.categories.length);
    expect(new Set(classifier.categories).size).toBe(classifier.categories.length);
  });
});
