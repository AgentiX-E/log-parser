/**
 * A spelling seen twice is not an event.
 *
 * Drain groups by similarity over a fixed-width token vector, so four spellings of one
 * sentence land in four clusters and the literal that varies stays in each template. The
 * annotation for this shape writes a wildcard, so the four clusters are four templates
 * where the corpus has one — and `PTA` counts a spurious template exactly like a wrong
 * line.
 *
 * What licenses the merge is the *size* of each spelling, not the shape of the position:
 * a spelling with three or more lines is a group the annotation may well keep (Linux
 * writes `syslogd startup succeeded` twice per program and keeps every one of them), while
 * a position whose every spelling is a one- or two-line family is a field the masker
 * missed. The four gates below are each pinned here, because a merge is a write that
 * cannot be undone by a later read.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { defaultPipelineConfig } from '../../src/pipeline/types.js';

/** Six lines: four spellings, none of them longer than two lines. */
const VOCABULARY_LINES = [
  'removing chargen',
  'removing chargen',
  'removing daytime',
  'removing daytime',
  'removing echo',
  'removing ftp',
];

const answerOf = (pipeline: LogParserPipeline, line: string): string =>
  pipeline.match(line)?.abstractTemplate ?? '';

const disabled = () => ({
  dataPlane: {
    ...defaultPipelineConfig().dataPlane,
    siblingVocabulary: { enabled: false },
  },
});

describe('sibling vocabulary', () => {
  it('answers four spellings with one template', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(VOCABULARY_LINES);

    const answers = new Set(VOCABULARY_LINES.map((line) => answerOf(pipeline, line)));
    expect([...answers]).toEqual(['removing <*>']);
    expect(pipeline.stats.siblingFamilies).toBe(1);
    expect(pipeline.stats.siblingTemplatesMerged).toBe(4);
  });

  it('leaves a family of three alone', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(['removing chargen', 'removing daytime', 'removing echo']);

    expect(pipeline.stats.siblingFamilies).toBe(0);
    expect(
      new Set(
        ['removing chargen', 'removing daytime', 'removing echo'].map((line) =>
          answerOf(pipeline, line),
        ),
      ).size,
    ).toBe(3);
  });

  it('leaves a family alone when one spelling has three lines', () => {
    const pipeline = new LogParserPipeline();
    const lines = [
      'removing chargen',
      'removing chargen',
      'removing chargen',
      'removing daytime',
      'removing echo',
      'removing ftp',
    ];
    pipeline.parseBatch(lines);

    expect(pipeline.stats.siblingFamilies).toBe(0);
  });

  it('never merges on the first token', () => {
    const pipeline = new LogParserPipeline();
    const lines = [
      'syslogd startup succeeded',
      'klogd startup succeeded',
      'irqbalance startup succeeded',
      'portmap startup succeeded',
      'hcid startup succeeded',
    ];
    pipeline.parseBatch(lines);

    expect(pipeline.stats.siblingFamilies).toBe(0);
    expect(new Set(lines.map((line) => answerOf(pipeline, line))).size).toBe(lines.length);
  });

  it('refuses a merge that would leave no literal', () => {
    const pipeline = new LogParserPipeline();
    const lines = ['10.0.0.1 5 alpha', '10.0.0.1 5 beta', '10.0.0.1 5 gamma', '10.0.0.1 5 delta'];
    pipeline.parseBatch(lines);

    // `<IP> <NUM> <*>` is not a template: it is a bare wildcard sequence, and the four
    // spellings are the only thing that names the event.
    expect(pipeline.stats.siblingFamilies).toBe(0);
  });

  it('reads a member with the merged template after a batch', () => {
    const pipeline = new LogParserPipeline();
    const results = pipeline.parseBatch(VOCABULARY_LINES);

    expect(new Set(results.map((result) => result.abstractTemplate))).toEqual(
      new Set(['removing <*>']),
    );
    // The batch and the incremental reader must agree, or arrival order decides the answer.
    expect(VOCABULARY_LINES.map((line) => answerOf(pipeline, line))).toEqual(
      results.map((result) => result.abstractTemplate),
    );
  });

  it('admits a spelling the family never showed', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(VOCABULARY_LINES);

    expect(answerOf(pipeline, 'removing kshell')).toBe('removing <*>');
  });

  it('does nothing when the switch is off', () => {
    const pipeline = new LogParserPipeline({ layers: disabled() });
    pipeline.parseBatch(VOCABULARY_LINES);

    expect(pipeline.stats.siblingFamilies).toBe(0);
    expect(new Set(VOCABULARY_LINES.map((line) => answerOf(pipeline, line))).size).toBe(4);
  });

  it('counts spellings, not lines', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(VOCABULARY_LINES);

    expect(pipeline.stats.siblingTemplatesMerged).toBe(4);
  });

  it('survives a state round-trip', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(VOCABULARY_LINES);
    const restored = LogParserPipeline.deserialize(pipeline.serializeState());

    expect(restored.stats.siblingFamilies).toBe(1);
    expect(answerOf(restored, 'removing daytime')).toBe('removing <*>');
  });
});
