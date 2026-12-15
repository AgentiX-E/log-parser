/**
 * Frame completion through the pipeline.
 *
 * The unit tests pin the rule; these pin the *write*. A frame is only worth anything
 * if it reaches the template a caller receives, and it must not reach it when the
 * evidence or a sibling event says otherwise. Every case runs the real pipeline —
 * no provider, no stub — because the defect being fixed lived in the seam between
 * masking, clustering and the write gate, not in any one of them.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

/** Lines whose only varying token is a key-bound value. */
const KEY_FRAME_LINES = [
  'sshd session opened uid=1000 rhost=10.1.2.3 done',
  'sshd session opened uid=1001 rhost=intranet.example.com done',
  'sshd session opened uid=1002 rhost=10.1.2.9 done',
];

describe('frame completion', () => {
  it('keeps the key a wildcard would have discarded', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(KEY_FRAME_LINES);

    // Masking types the two values differently (`<IP>` and `<HOSTNAME>`), so Drain
    // wildcards the position and the `rhost=` text goes with it.
    const template = pipeline.match(KEY_FRAME_LINES[0]!)?.template ?? '';
    expect(template).toContain('rhost=<*>');
    expect(template).not.toContain('<*> <*>');
    expect(pipeline.stats.frameEnriched).toBeGreaterThan(0);
  });

  it('reports the enriched template to every member, not only the last one', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(KEY_FRAME_LINES);
    for (const line of KEY_FRAME_LINES) {
      expect(pipeline.match(line)?.template).toContain('rhost=<*>');
    }
  });

  it('leaves the template alone when the mechanism is switched off', () => {
    const pipeline = new LogParserPipeline({
      layers: { dataPlane: { templateEnrichment: { enabled: false } } },
    });
    pipeline.parseBatch(KEY_FRAME_LINES);

    const template = pipeline.match(KEY_FRAME_LINES[0]!)?.template ?? '';
    expect(template).not.toContain('rhost=<*>');
    expect(pipeline.stats.frameEnriched).toBe(0);
  });

  it('does not let a frame capture a line outside its own cluster', () => {
    // A frame makes the template *more* specific, so the risk is not capture but
    // over-specification: a key read from the wrong position would stop the
    // template matching its own members. The unrelated line is the control.
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch([...KEY_FRAME_LINES, 'unrelated event 42 happened']);

    expect(pipeline.match(KEY_FRAME_LINES[0]!)?.template).toContain('rhost=<*>');
    expect(pipeline.match('unrelated event 42 happened')?.template).not.toContain('rhost');
  });

  it('does not spend a single token on it', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(KEY_FRAME_LINES);
    expect(pipeline.stats.llmCalls).toBe(0);
    expect(pipeline.stats.llmTokensConsumed).toBe(0);
  });

  it('keeps working when parse() is used instead of parseBatch()', () => {
    // Frame completion is a batch-time stage: it needs the membership a single line
    // cannot provide. Calling parse() alone must still produce a correct template,
    // just without the frame.
    const pipeline = new LogParserPipeline();
    for (const line of KEY_FRAME_LINES) pipeline.parse(line);
    expect(pipeline.stats.frameEnriched).toBe(0);
    expect(pipeline.match(KEY_FRAME_LINES[0]!)?.template).toBeDefined();
  });

  it('frames on every masked shape, not the first arrival window', () => {
    // Mac full-scale, cluster 432: 66 members, the first 32 all spell the program
    // `QQ[10018]:`, later members spell `Mail[11203]:` for the same event. The
    // ordinary member list is capped at 32, so frame completion saw one program
    // shape, narrowed the wildcard to `QQ[<*>]:`, and answered `null` for the later
    // members it had just parsed.
    const event = (program: string, host: string, index: number): string =>
      `Jul  3 15:47:20 ${host} ${program}[${10000 + index}]: tcp_connection_destination_perform_socket_connect ${20000 + index} connectx to 117.135.172.${(index % 250) + 1}:443@0 failed: [65] No route to host`;
    // Two spellings of the hostname keep the program token from being the only
    // varying position: event separation refuses to split on a discriminator when
    // another position disagrees, so frame completion is the stage under test.
    const host = (index: number): string =>
      index % 2 === 0 ? 'calvisitor-10-105-160-95' : 'authorMacBook-Pro';
    const lines = [
      ...Array.from({ length: 36 }, (_, index) => event('QQ', host(index), index)),
      ...Array.from({ length: 2 }, (_, index) => event('Mail', host(index), 36 + index)),
    ];
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(lines);
    for (const line of lines.slice(36)) {
      expect(pipeline.match(line)?.template).toContain('<*>');
    }
  });

  it('survives a second batch without duplicating the frame', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch(KEY_FRAME_LINES);
    const first = pipeline.match(KEY_FRAME_LINES[0]!)?.template;
    pipeline.parseBatch(KEY_FRAME_LINES);
    expect(pipeline.match(KEY_FRAME_LINES[0]!)?.template).toBe(first);
  });
});
