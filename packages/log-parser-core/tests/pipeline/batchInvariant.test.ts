/**
 * One answer per line, whichever door the reader comes in by.
 *
 * `parseBatch` used to answer from the state it saw *before* the batch stages ran, and
 * those stages rewrite templates. The consequence was not a stale cache that clears
 * itself: a cluster's first member kept the raw data-plane template for the life of the
 * batch, so the same event reported one template for the lines that arrived early and a
 * different one for the lines that arrived late.
 *
 * Thunderbird is the measurement that found it. 568 identical lines
 * (`synchronized to 10.100.20.250, stratum 3`) form one cluster whose completed frame
 * keeps the comma the annotation keeps — `synchronized to <*>, stratum <*>` — and 249 of
 * them reported `synchronized to <*> stratum <NUM>`, losing the comma. Reading the same
 * 568 lines one at a time through `match()` always described the right event, which is
 * how the disagreement was noticed: two public methods, one line, two answers.
 *
 * The contract these tests hold is the one an incremental reader depends on: after a
 * batch has settled, the batch answer and the single-line answer describe the same event,
 * and `logId` is still the caller's own identity for the line.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

/**
 * A family whose frame is completed by the batch, with early and late members.
 *
 * The address is spelled two ways — a dotted quad and a hostname — so the data plane
 * widens the token to `<*>` and the frame stage has to put `rhost=` back. Every line is
 * one event, so the batch's answer must be that frame from the first line onward.
 */
const SSH = [
  'Failed password for root from rhost=10.100.20.250 port 22',
  'Failed password for root from rhost=gw.example.com port 22',
  'Failed password for root from rhost=10.100.28.250 port 22',
  'Failed password for root from rhost=gw2.example.com port 22',
];

/** A family that only the collapse stage can answer: one event rendered at three widths. */
const PROXIED = [
  ...Array.from(
    { length: 4 },
    (_unused, index) => `proxy:5070 close, 0 bytes sent, 0 bytes received, lifetime 00:0${index}`,
  ),
  ...Array.from(
    { length: 4 },
    (_unused, index) =>
      `proxy:5070 close, 1190 bytes (1.16 KB) sent, 0 bytes received, lifetime 00:0${index}`,
  ),
  ...Array.from(
    { length: 4 },
    (_unused, index) =>
      `proxy:5070 close, 1190 bytes (1.16 KB) sent, 1671 bytes (1.63 KB) received, lifetime 00:0${index}`,
  ),
];

function pipeline(): LogParserPipeline {
  return new LogParserPipeline({ drain: { simTh: 0.7, depth: 4, maxChildren: 100 } });
}

describe('parseBatch and match agree on every line', () => {
  it('after frame completion rewrote the cluster', () => {
    const subject = pipeline();
    const batch = subject.parseBatch(SSH);

    expect(subject.stats.frameEnriched).toBeGreaterThan(0);
    for (let index = 0; index < SSH.length; index += 1) {
      const single = subject.match(SSH[index]!);
      expect(single).not.toBeNull();
      expect(batch[index]!.abstractTemplate).toBe(single!.abstractTemplate);
      // And the frame really is the one the annotation keeps, on the first line as well
      // as the last: before the fix, the lines parsed before the frame existed kept a
      // bare `<*>` and the group was split in two.
      expect(batch[index]!.abstractTemplate).toBe(
        'Failed password for root from rhost=<*> port <*>',
      );
    }
  });

  it('after span collapse merged a width family', () => {
    const subject = pipeline();
    const batch = subject.parseBatch(PROXIED);

    expect(subject.stats.spanFamilies).toBeGreaterThan(0);
    for (let index = 0; index < PROXIED.length; index += 1) {
      const single = subject.match(PROXIED[index]!);
      expect(single).not.toBeNull();
      expect(batch[index]!.abstractTemplate).toBe(single!.abstractTemplate);
    }
    // One event, one answer: the collapsed run is what both doors report.
    expect(new Set(batch.map((result) => result.template)).size).toBe(1);
  });

  it('on a batch that rewrote nothing, the answers are the ones already taken', () => {
    const subject = pipeline();
    const lines = ['Service started successfully', 'Service stopped successfully'];
    const batch = subject.parseBatch(lines);

    expect(subject.stats.frameEnriched).toBe(0);
    expect(batch.map((result) => result.template)).toEqual(
      lines.map((line) => subject.match(line)!.template),
    );
  });
});

describe('logId', () => {
  it('is the caller s own identity, and the cursor advances once per line', () => {
    const subject = pipeline();
    const batch = subject.parseBatch(SSH);

    expect(batch.map((result) => result.logId)).toEqual(SSH.map((_unused, index) => String(index)));
    // Reading the batch back must not consume ids: the next parse continues the sequence
    // rather than continuing from twice the batch length.
    expect(subject.parse('Service started successfully').logId).toBe(String(SSH.length));
  });

  it('keeps the parameters the batch extracted', () => {
    const subject = pipeline();
    const batch = subject.parseBatch(SSH);
    // The frame is rewritten; the values inside it are still the line's.
    expect(batch[0]!.parameters.length).toBeGreaterThan(0);
  });
});
