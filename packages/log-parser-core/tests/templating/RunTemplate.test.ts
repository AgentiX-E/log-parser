/**
 * The run placeholder, in isolation.
 *
 * A run makes a template *narrower* than its lines, which is exactly the shape that
 * breaks every naive matcher: an optional stretch followed by a literal is the textbook
 * catastrophic-backtracking input. These tests therefore pin two things at once — the
 * language the placeholder accepts, and that the matcher reaches its answer by search
 * rather than by backtracking into the heat death of the universe.
 */
import { describe, expect, it } from 'vitest';
import {
  RUN_TOKEN,
  RunTemplate,
  countRunTokens,
  hasRunToken,
  isRunToken,
  runFrameOf,
} from '../../src/templating/RunTemplate.js';

describe('run token predicates', () => {
  it('recognises exactly the run placeholder', () => {
    expect(isRunToken(RUN_TOKEN)).toBe(true);
    expect(isRunToken('<*>')).toBe(false);
    expect(isRunToken('<+>,')).toBe(false);
  });

  it('finds a run anywhere in a template', () => {
    expect(hasRunToken(`a ${RUN_TOKEN} b`)).toBe(true);
    expect(hasRunToken('a <*> b')).toBe(false);
    expect(hasRunToken(`a <*${RUN_TOKEN}> b`)).toBe(false);
  });

  it('counts every run, including repeats', () => {
    expect(countRunTokens(`${RUN_TOKEN} x ${RUN_TOKEN} ${RUN_TOKEN}`)).toBe(3);
    expect(countRunTokens('x <*> y')).toBe(0);
  });

  it('reads a run that carries a frame as a run', () => {
    // The frame is the punctuation the absorbed token brought with it: `<*>,` is what
    // the annotation writes for a quantity field, and `<+>,` is the only template token
    // that can both absorb two tokens and keep the comma.
    expect(hasRunToken('size <+>, free <+>)')).toBe(true);
    expect(countRunTokens('size <+>, free <+>)')).toBe(2);
    expect(runFrameOf('<+>,')).toEqual({ prefix: '', suffix: ',' });
    expect(runFrameOf('<+>')).toEqual({ prefix: '', suffix: '' });
    expect(runFrameOf('<*>,')).toBeNull();
  });

  it('does not read a malformed placeholder as a framed run', () => {
    expect(runFrameOf(`<*${RUN_TOKEN}>`)).toBeNull();
  });
});

describe('RunTemplate construction', () => {
  it('normalises whitespace and exposes its tokens', () => {
    const template = new RunTemplate('  a   <+>  b ');
    expect(template.template).toBe('a <+> b');
    expect(template.tokens).toEqual(['a', '<+>', 'b']);
  });

  it('treats an empty template as no tokens', () => {
    const template = new RunTemplate('   ');
    expect(template.tokens).toEqual([]);
    expect(template.runs).toBe(0);
  });

  it('counts its runs', () => {
    expect(new RunTemplate('<+> a <+>').runs).toBe(2);
  });
});

describe('RunTemplate matching', () => {
  const close = new RunTemplate('<*>:<*> close, <*> bytes <+> sent, lifetime <+>');

  it('admits the reference width, where the run covers nothing', () => {
    expect(close.matches('proxy:5070 close, 0 bytes sent, lifetime 00:01')).toBe(true);
  });

  it('admits a wider rendering, where the run covers several tokens', () => {
    expect(close.matches('proxy:5070 close, 1,190 bytes (1.16 KB) sent, lifetime 00:02')).toBe(
      true,
    );
  });

  it('admits a line whose run is the last token', () => {
    expect(close.matches('proxy:5070 close, 0 bytes sent, lifetime 00:01 and then some')).toBe(
      true,
    );
  });

  it('refuses a line that carries tokens the template never placed', () => {
    // The run is in the middle, so it cannot swallow what follows the last literal.
    expect(new RunTemplate('a <+> end').matches('a b c end trailing')).toBe(false);
    expect(new RunTemplate('a <+> end').matches('a b c end')).toBe(true);
  });

  it('validates placeholder types, not token shapes', () => {
    const template = new RunTemplate('pid=<NUM> started');
    expect(template.matches('pid=1234 started')).toBe(true);
    expect(template.matches('pid=notanumber started')).toBe(false);
  });

  it('matches a placeholder that sits inside a token', () => {
    const template = new RunTemplate('<IP>:<NUM> open');
    expect(template.matches('10.0.0.1:8080 open')).toBe(true);
    expect(template.matches('10.0.0.1:http open')).toBe(false);
  });

  it('reads an unknown placeholder name as the literal text it is', () => {
    const template = new RunTemplate('<NOT_A_PLACEHOLDER> here');
    expect(template.matches('<NOT_A_PLACEHOLDER> here')).toBe(true);
    expect(template.matches('anything here')).toBe(false);
  });

  it('keeps the frame of the token a run absorbed', () => {
    // Spark's quantity field: the run covers the number and the unit, and the comma the
    // unit brought with it stays. Absorbing `5.2 KB` into a bare `<+>` would write
    // `size <*> free`, which is one character away from the annotation and still wrong.
    const template = new RunTemplate('(estimated size <+>, free <+>)');
    expect(template.matches('(estimated size 5.2 KB, free 5.2 KB)')).toBe(true);
    expect(template.matches('(estimated size 93.0 B, free 317.1 KB)')).toBe(true);
    expect(template.matches('(estimated size 5.2 KB free 5.2 KB)')).toBe(false);
  });

  it('keeps literal punctuation attached to a wildcard', () => {
    const template = new RunTemplate('<*>,');
    expect(template.matches('1,190,')).toBe(true);
    expect(template.matches('1,190')).toBe(false);
  });

  it('admits an empty line only to an empty template', () => {
    expect(new RunTemplate('').matches('   ')).toBe(true);
    expect(new RunTemplate('a').matches('   ')).toBe(false);
    expect(new RunTemplate('<+>').matches('   ')).toBe(true);
  });

  it('handles a template whose run is the only token', () => {
    const template = new RunTemplate('<+>');
    expect(template.matches('anything at all')).toBe(true);
    expect(template.matches('')).toBe(true);
  });

  it('does not explore the same prefix twice', () => {
    // Five runs separated by literals, driven by a line that fails only at the end: a
    // backtracking matcher inspects an exponential number of partitions here.
    const template = new RunTemplate('a <+> b <+> c <+> d <+> e <+> f');
    const line = `${'a '.repeat(1)}${'x '.repeat(40)}b ${'y '.repeat(40)}c ${'z '.repeat(
      40,
    )}d ${'w '.repeat(40)}e ${'v '.repeat(40)}f`;
    const started = Date.now();
    expect(template.matches(line)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('refuses a line that shares the prefix but not the suffix', () => {
    const template = new RunTemplate('a <+> b <+> c');
    expect(template.matches(`${'x '.repeat(50)}a y b z c`)).toBe(false);
    expect(template.matches('a y b z d')).toBe(false);
  });

  it('does not re-explore a template position it has already failed', () => {
    // Two adjacent runs reach the same `(token, position)` by different partitions; the
    // memo is what keeps that from multiplying out.
    const template = new RunTemplate('a <+> <+> b');
    expect(template.matches('a x y z c')).toBe(false);
    expect(template.matches('a x y z b')).toBe(true);
  });
});
