/**
 * Span collapse through the pipeline.
 *
 * The unit tests pin the licence; these pin the *write*, and the write is where the
 * mechanism failed the first time. A run template is narrower than the lines it admits, so
 * `retemplate` cannot file it in the prefix tree; the template has to reach template memory
 * or `match()` keeps answering with the split the stage was built to join. The first build
 * did everything except admit the reference width, and grouping stayed at 3.9%.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

/**
 * One proxy close event, rendered at four widths.
 *
 * The Proxifier close event itself is now normalised by the masking chain (host:port,
 * byte direction and lifetime have their own rules), so the mechanism is exercised on a
 * close-shaped event whose framing words no mask claims: widths still differ by the
 * optional parenthesised quantity between the number and its direction word.
 *
 * The thousands separators are deliberately absent: `1,190` is masked as two numbers, and
 * two numbers at one position is a literal frame (`<*>,<*>`) the licence is right to
 * refuse — a property pinned in `SpanCollapse.test.ts`, not something to work around here.
 */
const WIDTH_LINES = [
  'gate:5070 end, 0 items sent, 0 items received, elapsed 00:01',
  'gate:5070 end, 0 items sent, 0 items received, elapsed 00:02',
  'gate:5070 end, 350 items sent, 0 items received, elapsed 00:03',
  'gate:5070 end, 1190 items (1 KB) sent, 1671 items (2 KB) received, elapsed 00:04',
  'gate:5070 end, 1190 items (1 KB) sent, 900 items received, elapsed 00:05',
  'gate:5070 end, 0 items sent, 1024 items (1 KB) received, elapsed 00:06',
];

const answerOf = (pipeline: LogParserPipeline, line: string): string =>
  pipeline.match(line)?.abstractTemplate ?? '';

describe('span collapse', () => {
  it('answers every rendered width with one event', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(WIDTH_LINES);

    const answers = new Set(WIDTH_LINES.map((line) => answerOf(pipeline, line)));
    expect(answers.size).toBe(1);
    // The run renders as `<*>`: the annotation has no notation for a span, and scoring
    // reads the abstract form.
    expect([...answers][0]).toBe(
      'gate:<*> end, <*> items <*> sent, <*> items <*> received, elapsed <*>:<*>',
    );
  });

  it('keeps the run in the template callers receive', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(WIDTH_LINES);

    const template = pipeline.match(WIDTH_LINES[0]!)?.template ?? '';
    expect(template).toContain('<+>');
  });

  it('reports the family it merged', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(WIDTH_LINES);

    expect(pipeline.stats.spanFamilies).toBe(1);
    expect(pipeline.stats.spansCollapsed).toBeGreaterThanOrEqual(2);
  });

  it('splits the event again when the stage is switched off', () => {
    // The defect, kept as a control: without the stage the same six lines produce four
    // abstract templates, and grouping accuracy reads that partition.
    const pipeline = new LogParserPipeline({
      layers: { dataPlane: { spanCollapse: { enabled: false } } },
    });
    pipeline.parseBatch(WIDTH_LINES);

    const answers = new Set(WIDTH_LINES.map((line) => answerOf(pipeline, line)));
    expect(answers.size).toBeGreaterThan(1);
    expect(pipeline.stats.spanFamilies).toBe(0);
    expect(pipeline.stats.spansCollapsed).toBe(0);
  });

  it('answers the same from parse() and match()', () => {
    // Template memory is the single authority for both entry points; a write that reached
    // only one of them would let the same line answer twice, differently.
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(WIDTH_LINES);

    for (const line of WIDTH_LINES) {
      const fromParse = pipeline.parse(line).abstractTemplate;
      expect(fromParse).toBe(answerOf(pipeline, line));
    }
  });

  it('does not absorb an event that differs by a word', () => {
    const sibling = 'gate:5070 end, 0 items forwarded, 0 items received, elapsed 00:07';
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch([...WIDTH_LINES, sibling]);

    expect(answerOf(pipeline, sibling)).not.toBe(answerOf(pipeline, WIDTH_LINES[0]!));
  });

  it('answers the same after a second batch', () => {
    // The stage runs on every batch, and the group it wrote is now reachable only through
    // the alias: a second pass must find nothing to merge rather than merge again.
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(WIDTH_LINES);
    const first = WIDTH_LINES.map((line) => answerOf(pipeline, line));

    pipeline.parseBatch(WIDTH_LINES);
    expect(WIDTH_LINES.map((line) => answerOf(pipeline, line))).toEqual(first);
    expect(pipeline.stats.spanFamilies).toBe(1);
  });

  it('leaves a single-width event alone', () => {
    const lines = ['worker admitted job 1', 'worker admitted job 2', 'worker admitted job 3'];
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(lines);

    expect(pipeline.stats.spanFamilies).toBe(0);
    expect(pipeline.match(lines[0]!)?.template ?? '').not.toContain('<+>');
  });
});
