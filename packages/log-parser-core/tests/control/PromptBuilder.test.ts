import { describe, it, expect } from 'vitest';
import { PromptBuilder } from '../../src/control/PromptBuilder.js';

describe('PromptBuilder', () => {
  it('should have a non-empty system prompt', () => {
    expect(PromptBuilder.SYSTEM_PROMPT.length).toBeGreaterThan(100);
  });

  it('should include log samples in numbered format', () => {
    const p = PromptBuilder.build(['User alice logged in', 'User bob logged in']);
    expect(p).toContain('[1] User alice logged in');
    expect(p).toContain('[2] User bob logged in');
  });

  it('should mention template extraction and TEMPLATE tags', () => {
    const p = PromptBuilder.build(['test']);
    expect(p).toContain('template');
    expect(p).toContain('<TEMPLATE>');
  });

  it('should handle single sample', () => {
    const p = PromptBuilder.build(['only one']);
    expect(p).toContain('[1] only one');
  });

  it('should handle empty samples', () => {
    const p = PromptBuilder.build([]);
    expect(p.length).toBeGreaterThan(0);
  });

  it('should be deterministic', () => {
    const s = ['a', 'b', 'c'];
    expect(PromptBuilder.build(s)).toBe(PromptBuilder.build(s));
  });

  it('should include all variable types in system prompt', () => {
    const types = [
      '<IP>',
      '<NUM>',
      '<PATH>',
      '<UUID>',
      '<EMAIL>',
      '<TIMESTAMP>',
      '<HOSTNAME>',
      '<*>',
    ];
    for (const t of types) expect(PromptBuilder.SYSTEM_PROMPT).toContain(t);
  });

  // ── buildWithExamples (I4 continued) ──

  it('buildWithExamples returns base when domain is missing', () => {
    const result = PromptBuilder.buildWithExamples(['log a']);
    expect(result).toContain('log a');
    expect(result).not.toContain('Here are examples');
  });

  it('buildWithExamples returns base when domain not in FEW_SHOT', () => {
    const result = PromptBuilder.buildWithExamples(['log a'], 'nonexistent');
    expect(result).toContain('log a');
    expect(result).not.toContain('Here are examples');
  });

  it('buildWithExamples includes examples for openstack domain', () => {
    const result = PromptBuilder.buildWithExamples(['test log'], 'openstack');
    expect(result).toContain('Here are examples');
  });
});

/**
 * Batch prompt construction.
 *
 * The index is the alignment key, so the prompt has to (a) state it, (b) number the
 * groups consistently with it, and (c) demand an entry for every group. A prompt
 * that omits any of the three produces answers that cannot be mapped back.
 */
describe('PromptBuilder.buildBatch', () => {
  it('numbers groups and samples independently', () => {
    const prompt = PromptBuilder.buildBatch([['a 1', 'a 2'], ['b 1']]);

    expect(prompt).toContain('2 independent groups');
    expect(prompt).toContain('### Group 0\n[1] a 1\n[2] a 2');
    expect(prompt).toContain('### Group 1\n[1] b 1');
  });

  it('names the JSON contract and its index field', () => {
    const prompt = PromptBuilder.buildBatch([['x']]);

    expect(prompt).toContain('"groups"');
    expect(prompt).toContain('"index"');
    expect(prompt).toContain('Every group index must appear exactly once');
  });

  it('states that groups never share a template', () => {
    expect(PromptBuilder.buildBatch([['x'], ['y']])).toContain('never share a template');
  });

  it('handles a single empty group without throwing', () => {
    expect(PromptBuilder.buildBatch([[]])).toContain('### Group 0');
  });
});

/**
 * Review prompts.
 *
 * Supplying the current template turns extraction into adjudication. The prompt has
 * to carry it explicitly, or the model re-derives the template from the same evidence
 * that produced it — measured behaviour: it "repaired" `user <*>` back to `user root`.
 */
describe('PromptBuilder.buildBatch with current templates', () => {
  it('shows the template in force for each group', () => {
    const prompt = PromptBuilder.buildBatch([['a 1', 'a 2'], ['b 1']], ['a <*>', 'b <*>']);

    expect(prompt).toContain('### Group 0\ncurrent: a <*>');
    expect(prompt).toContain('### Group 1\ncurrent: b <*>');
  });

  it('asks for adjudication rather than extraction', () => {
    const prompt = PromptBuilder.buildBatch([['x']], ['x']);

    expect(prompt).toContain('Decide which of its constants');
    expect(prompt).toContain('Keep the word count identical');
    expect(prompt).not.toContain('Extract one template per group');
  });

  it('falls back to extraction when a hint is missing for a group', () => {
    const prompt = PromptBuilder.buildBatch([['x'], ['y']], ['x <*>']);

    expect(prompt).toContain('### Group 0\ncurrent: x <*>');
    expect(prompt).toContain('### Group 1\n[1] y');
  });

  it('keeps the extraction contract when no hints are supplied', () => {
    expect(PromptBuilder.buildBatch([['x']])).toContain('Extract one template per group');
  });
});
