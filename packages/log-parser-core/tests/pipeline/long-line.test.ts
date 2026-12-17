/**
 * Lines that exceed the JavaScript regex engine's limits.
 *
 * Real logs carry payloads: a minified JSON blob, a base64 attachment, a heap
 * dump row. Those lines must be parsed like any other — the engine describes the
 * line, it does not throw `SyntaxError: Regular expression too large`.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

describe('LogParserPipeline oversized lines', () => {
  it('parses a single 50,000-character token and keeps its template stable', () => {
    const pipeline = new LogParserPipeline();
    const line = 'x'.repeat(50_000);
    const first = pipeline.parse(line);
    expect(first.template).toBe(line);
    expect(first.templateId).toBeGreaterThan(0);

    const second = pipeline.parse(line);
    expect(second.templateId).toBe(first.templateId);
    expect(second.template).toBe(first.template);
    expect(pipeline.match(line)?.templateId).toBe(first.templateId);
  });

  it('parses lines with thousands of columns and reports the changing value', () => {
    const pipeline = new LogParserPipeline();
    const base = Array.from({ length: 5000 }, () => 'tok');
    const first = pipeline.parse(base.join(' '));
    expect(first.template).toBe(base.join(' '));

    const changed = base.map((token, index) => (index === 7 ? 'other' : token)).join(' ');
    const second = pipeline.parse(changed);
    expect(second.templateId).toBe(first.templateId);
    expect(second.template).toContain('<*>');
    expect(second.parameters.map((parameter) => parameter.value)).toContain('other');
    expect(pipeline.match(changed)?.templateId).toBe(first.templateId);
  });

  it('batches a line with tens of thousands of tokens without quadratic indexing', () => {
    const pipeline = new LogParserPipeline();
    const line = `${'a '.repeat(30_000)}end`;
    const results = pipeline.parseBatch([line]);
    expect(results).toHaveLength(1);
    expect(results[0]!.template).toBe(line);
    expect(results[0]!.templateId).toBe(pipeline.parse(line).templateId);
    expect(pipeline.match(line)?.templateId).toBe(results[0]!.templateId);
  });

  it('returns one answer per line in a batch mixing normal and oversized lines', () => {
    const pipeline = new LogParserPipeline();
    const long = 'z'.repeat(40_000);
    const results = pipeline.parseBatch(['User alice logged in', long, 'User bob logged in']);
    expect(results).toHaveLength(3);
    expect(results[1]!.template).toBe(long);
    expect(results[0]!.templateId).toBe(results[2]!.templateId);
  });
});
