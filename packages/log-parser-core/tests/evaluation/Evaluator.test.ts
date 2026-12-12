/**
 * Evaluator semantics tests.
 *
 * Every expectation here is derived from TA-Eval-Rep (the Loghub-2.0 evaluator),
 * not from this implementation. Where a number looks surprising — GA 1.0 with PA
 * 0.0, for instance — the comment states why the literature defines it that way.
 */
import { describe, it, expect } from 'vitest';
import { Evaluator } from '../../src/evaluation/Evaluator.js';
import type { ParsedLogEntry, GroundTruthEntry } from '../../src/evaluation/Evaluator.js';
import { TemplateMetricsInputError } from '../../src/evaluation/templateMetrics.js';

describe('Evaluator', () => {
  const evaluator = new Evaluator();

  describe('perfect match', () => {
    it('returns every metric at 1.0 and NED 0', () => {
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'User <*> logged', eventId: 'E1' },
        { logId: '2', template: 'ERROR <*> failed', eventId: 'E2' },
      ];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'User <*> logged', eventId: 'E1' },
        { logId: '2', template: 'ERROR <*> failed', eventId: 'E2' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.ga).toBe(1);
      expect(result.pa).toBe(1);
      expect(result.pta).toBe(1);
      expect(result.rta).toBe(1);
      expect(result.fta).toBe(1);
      expect(result.ned).toBe(0);
      expect(result.accurateEvents).toBe(3);
      expect(result.groundTruthTemplates).toBe(2);
      expect(result.parsedTemplates).toBe(2);
    });
  });

  describe('grouping right, template wrong', () => {
    it('reports GA 1.0 and PA/FTA 0.0', () => {
      // Two oracle groups, each mapped to its own parsed template, but both
      // template strings are wrong. TA-Eval-Rep counts this as perfect grouping
      // and zero template accuracy. Quoting GA alone would call this a success.
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'User X logged', eventId: 'p1' },
        { logId: '1', template: 'User X logged', eventId: 'p1' },
        { logId: '2', template: 'ERROR Y failed', eventId: 'p2' },
      ];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'User <*> logged', eventId: 'E1' },
        { logId: '2', template: 'ERROR <*> failed', eventId: 'E2' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.ga).toBe(1);
      expect(result.pa).toBe(0);
      expect(result.pta).toBe(0);
      expect(result.fta).toBe(0);
    });
  });

  describe('contaminated group', () => {
    it('reports GA 0 when one parsed template mixes two oracle groups', () => {
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'MERGED <*>', eventId: 'p1' },
        { logId: '1', template: 'MERGED <*>', eventId: 'p1' },
      ];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'ERROR <*> failed', eventId: 'E2' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.ga).toBe(0);
      expect(result.fga).toBe(0);
      expect(result.pa).toBe(0);
    });
  });

  describe('partial group', () => {
    it('reports GA 0 when a parsed group is a strict subset of an oracle group', () => {
      // TA-Eval-Rep requires the parsed template to be used by exactly as many
      // lines as the oracle group, so a split group scores zero for that group.
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'p1' },
        { logId: '1', template: 'User <*> logged', eventId: 'p1' },
        { logId: '2', template: 'Other', eventId: 'p2' },
      ];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'User <*> logged', eventId: 'E1' },
        { logId: '2', template: 'User <*> logged', eventId: 'E1' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      // The parsed template that is right is right for the whole oracle group,
      // so PTA/RTA credit it; grouping does not, because the group was split.
      expect(result.ga).toBe(0);
      expect(result.pta).toBe(0.5);
      expect(result.rta).toBe(1);
      expect(result.fta).toBeCloseTo(2 / 3, 9);
    });
  });

  describe('over-splitting', () => {
    it('keeps PTA/RTA distinct when the same template is produced by two clusters', () => {
      // Both lines carry the correct template string, so the template pass sees a
      // single correct template; grouping sees two templates for one oracle group.
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'p1' },
        { logId: '1', template: 'User <*> logged', eventId: 'p2' },
      ];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged', eventId: 'E1' },
        { logId: '1', template: 'User <*> logged', eventId: 'E1' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.ga).toBe(1);
      expect(result.pta).toBe(1);
      expect(result.rta).toBe(1);
      expect(result.fta).toBe(1);
    });
  });

  describe('empty input', () => {
    it('returns zeros rather than NaN or an optimistic 1.0', () => {
      const result = evaluator.evaluate([], []);
      expect(result.ga).toBe(0);
      expect(result.fga).toBe(0);
      expect(result.pa).toBe(0);
      expect(result.pta).toBe(0);
      expect(result.rta).toBe(0);
      expect(result.fta).toBe(0);
      expect(result.ned).toBe(0);
      expect(Number.isNaN(result.ga)).toBe(false);
      expect(Number.isNaN(result.fta)).toBe(false);
    });
  });

  describe('alignment', () => {
    it('throws when a parsed entry has no ground-truth counterpart', () => {
      const parsed: ParsedLogEntry[] = [
        { logId: '0', template: 'User <*> logged' },
        { logId: '999', template: 'orphan' },
      ];
      const gt: GroundTruthEntry[] = [{ logId: '0', template: 'User <*> logged' }];

      expect(() => evaluator.evaluate(parsed, gt)).toThrow(TemplateMetricsInputError);
    });

    it('evaluates the intersection when the ground truth has extra rows', () => {
      const parsed: ParsedLogEntry[] = [{ logId: '0', template: 'User <*> logged' }];
      const gt: GroundTruthEntry[] = [
        { logId: '0', template: 'User <*> logged' },
        { logId: '1', template: 'never seen' },
      ];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.totalLines).toBe(1);
      expect(result.pa).toBe(1);
    });
  });

  describe('NED', () => {
    it('calculates normalized edit distance for near-identical templates', () => {
      const parsed: ParsedLogEntry[] = [{ logId: '0', template: 'User <*> logged in' }];
      const gt: GroundTruthEntry[] = [{ logId: '0', template: 'User <*> logged' }];

      const result = evaluator.evaluate(parsed, gt);
      expect(result.ned).toBeGreaterThan(0);
      expect(result.ned).toBeLessThan(0.2);
    });

    it('returns NED 0 for identical templates', () => {
      const parsed: ParsedLogEntry[] = [{ logId: '0', template: 'A <*> B' }];
      const gt: GroundTruthEntry[] = [{ logId: '0', template: 'A <*> B' }];
      expect(evaluator.evaluate(parsed, gt).ned).toBe(0);
    });

    it('handles a single log entry', () => {
      const parsed: ParsedLogEntry[] = [{ logId: '0', template: 'X' }];
      const gt: GroundTruthEntry[] = [{ logId: '0', template: 'X' }];
      const result = evaluator.evaluate(parsed, gt);
      expect(result.ga).toBe(1);
      expect(result.ned).toBe(0);
    });
  });
});

describe('Evaluator — degenerate inputs', () => {
  it('reports every unaligned row and truncates long lists', () => {
    const evaluator = new Evaluator();
    const parsed = Array.from({ length: 7 }, (_, i) => ({ logId: `p${i}`, template: 'a <*>' }));

    expect(() => evaluator.evaluate(parsed, [])).toThrow(/p0, p1, p2, p3, p4…/);
  });

  it('scores two empty templates as identical', () => {
    const evaluator = new Evaluator();
    const result = evaluator.evaluate(
      [{ logId: '1', template: '' }],
      [{ logId: '1', template: '', eventId: 'E1' }],
    );
    expect(result.ned).toBe(0);
  });
});
