/**
 * Shape memory — the structural tier behind `match()`.
 *
 * Drain's own matcher asks a narrow question: at a wildcard position it accepts only a
 * *mask token*, because in its world a wildcard is always a masked value. A pipeline
 * that masks deliberately leaves some positions unmasked, so Drain widens the template
 * to `<*>` and then cannot recognise the very lines that widened it. `parse()` returns a
 * template for those lines and `match()` returns `null`, which is a contract that
 * contradicts itself.
 *
 * This memory answers the same question structurally: same token count, same literals,
 * any non-space run where the template has a placeholder. It stores templates, not lines,
 * so its size follows the number of events rather than the number of log lines.
 */
import { describe, it, expect } from 'vitest';
import { ShapeMemory } from '../../src/pipeline/ShapeMemory.js';

const shape = (clusterId: number, template: string) => ({
  clusterId,
  tokens: template.split(' '),
});

describe('ShapeMemory', () => {
  it('recalls a cluster whose wildcard stands where the line has a literal', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(7, 'session opened for user <*> by <*>')]);

    expect(memory.recall('session opened for user root by LOGIN(uid=0)')).toEqual({
      clusterId: 7,
      template: 'session opened for user <*> by <*>',
    });
  });

  it('refuses a line whose literals differ', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(7, 'session opened for user <*> by <*>')]);

    expect(memory.recall('session closed for user root by LOGIN(uid=0)')).toBeNull();
  });

  it('refuses a line of a different length', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(7, 'session opened for user <*>')]);

    expect(memory.recall('session opened for user root by sshd')).toBeNull();
  });

  it('answers a typed-placeholder mismatch through the loose fallback', () => {
    // `parse()` has a loose tier and `match()` did not, so a line the pipeline classified
    // came back as "no template" one process later. The memory now reads the same three
    // tiers: strict first, and the loose reading only when nothing strict admits the line.
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(3, 'connection from <IP> closed')]);

    expect(memory.recall('connection from nowhere closed')).toEqual({
      clusterId: 3,
      template: 'connection from <IP> closed',
    });
  });

  it('still prefers a strict reading over a loose one', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [
      shape(4, 'connection from <*> closed'),
      shape(5, 'connection from <IP> closed'),
    ]);

    // The wildcard template admits an IPv4 strictly, and the typed one only loosely.
    expect(memory.recall('connection from 10.0.0.7 closed')?.clusterId).toBe(4);
  });

  it('refuses a line whose literals differ, loosely or not', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(3, 'connection from <IP> closed')]);

    expect(memory.recall('connection from 10.0.0.7 opened')).toBeNull();
  });

  it('prefers the most specific template when several admit the line', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(1, 'disk <*> at <*>'), shape(2, 'disk usage at <*>')]);

    expect(memory.recall('disk usage at 42')?.clusterId).toBe(2);
  });

  it('breaks a specificity tie by cluster age so the answer is stable', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(9, 'a <*> c'), shape(4, 'a b <*>')]);

    expect(memory.recall('a b c')?.clusterId).toBe(4);
  });

  it('reaches a template that starts with a placeholder', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(5, '<IP> accepted <NUM>')]);

    expect(memory.recall('session opened for user root')).toBeNull();
    expect(memory.recall('10.0.0.7 accepted 42')?.clusterId).toBe(5);
  });

  it('does not compute the shapes at all when the revision has not moved', () => {
    const memory = new ShapeMemory();
    let walks = 0;
    const shapes = () => {
      walks += 1;
      return [shape(1, 'a <*>')];
    };
    memory.refresh(1, shapes);
    memory.refresh(1, shapes);
    memory.refresh(1, shapes);

    expect(walks).toBe(1);
  });

  it('rebuilds only when the revision moves', () => {
    const memory = new ShapeMemory();
    memory.refresh(1, () => [shape(1, 'a <*>')]);
    memory.refresh(1, () => [shape(2, 'b <*>')]);

    expect(memory.recall('a x')?.clusterId).toBe(1);
    expect(memory.recall('b x')).toBeNull();

    memory.refresh(2, () => [shape(2, 'b <*>')]);
    expect(memory.recall('b x')?.clusterId).toBe(2);
  });

  it('reaches a template whose first token carries a placeholder', () => {
    // The line's first token is `release:lock=189667585,`, the template's is
    // `release:lock=<NUM>,`. Keying the bucket by the first token as written would put
    // them in two different buckets and the template could never be found.
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(4, 'release:lock=<NUM>, flg=<HEX>, <*>, uid=<NUM>,')]);

    expect(memory.recall('release:lock=189667585, flg=0x0, tag="x", uid=1000,')?.clusterId).toBe(4);
  });

  it('keeps the incumbent when the next candidate is less specific', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(1, 'a x b'), shape(2, 'a <*> b')]);

    expect(memory.recall('a x b')?.clusterId).toBe(1);
  });

  it('skips a cluster with no template', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [{ clusterId: 1, tokens: [] }]);

    expect(memory.size).toBe(0);
    expect(memory.recall('a b')).toBeNull();
  });

  it('reports how many clusters it holds', () => {
    const memory = new ShapeMemory();
    memory.refresh(1, () => [shape(1, 'a <*>'), shape(2, 'b <*>'), shape(3, 'a <*>')]);

    expect(memory.size).toBe(3);
  });

  it('has nothing to recall before it is built', () => {
    const memory = new ShapeMemory();

    expect(memory.recall('a b')).toBeNull();
    expect(memory.size).toBe(0);
  });

  it('ignores an empty line', () => {
    const memory = new ShapeMemory();
    memory.refresh(0, () => [shape(1, 'a <*>')]);

    expect(memory.recall('')).toBeNull();
  });

  it('bounds how many candidates one bucket is allowed to cost', () => {
    // A bucket is keyed by token count and first literal, so a corpus whose lines all
    // start with a placeholder puts every cluster of that length in one bucket. The
    // bound is a guard against that, not a search order: a hit past it is a miss.
    const shapes = [shape(1, 'a b'), shape(2, 'a c'), shape(3, 'a <*>')];
    expect(new ShapeMemory({ maxCandidates: 2 }).recall('a x')).toBeNull();

    const memory = new ShapeMemory();
    memory.refresh(0, () => shapes);
    expect(memory.recall('a x')?.clusterId).toBe(3);
  });
});

describe('recall across a mask that changes the token count', () => {
  it('finds the template filed at the masked width when the line is wider', () => {
    // Templates are filed at the width they were mined at, which is the *masked* width; a
    // span mask collapses the line before it is filed. `[Fri Jun 10 11:32:27 2005]` is
    // five tokens unmasked and one in the template, so a lookup keyed only on the
    // unmasked width never reaches the bucket: 180 lines of the full Apache error log
    // were answered `null` for a template sitting one bucket over.
    const memory = new ShapeMemory();
    memory.refresh(1, () => [
      { clusterId: 7, tokens: ['[<ALPHA_DATE>]', 'error', 'customer', '<NUM>'] },
    ]);
    const line = '[Fri Jun 10 11:32:27 2005] error customer 42';

    expect(memory.recall(line)).toBeNull();
    expect(memory.recall(line, ['[<ALPHA_DATE>]', 'error', 'customer', '42'])).toEqual({
      clusterId: 7,
      template: '[<ALPHA_DATE>] error customer <NUM>',
    });
  });

  it('still prefers the more specific template when both buckets answer', () => {
    const memory = new ShapeMemory();
    memory.refresh(1, () => [
      { clusterId: 1, tokens: ['<*>', 'error', '<*>'] },
      { clusterId: 2, tokens: ['<*>', 'error', 'customer <NUM>'] },
    ]);
    expect(
      memory.recall('time error customer 42', ['<*>', 'error', 'customer 42'])?.clusterId,
    ).toBe(2);
  });
});
