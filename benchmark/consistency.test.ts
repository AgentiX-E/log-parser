/**
 * The admission gate's own correctness.
 *
 * This file exists because the gate published a defect that was not one: it read every
 * non-run template against the line's *masked* text, and a mask can be coarser than the
 * template mined from it. Fifty-six Mac lines were reported as "denied by their own
 * template" and were, on the text they actually wrote, admitted.
 */
import { describe, it, expect } from 'vitest';
import { admits } from './consistency.js';

const witnesses = (raw: string, masked: string) => ({ raw, masked });

describe('admits', () => {
  it('reads a template against the text the line wrote when a coarser mask swallowed a literal', () => {
    // The published case: the template keeps `com.apple.` as text, the chain read the
    // whole token as a host name, and only the raw token can decide it.
    const template = 'bootstrap_check_in(): com.apple.<*>';
    expect(
      admits(
        template,
        witnesses(
          'bootstrap_check_in(): com.apple.bsd.dirhelper',
          'bootstrap_check_in(): <HOSTNAME>',
        ),
      ),
    ).toBe(true);
  });

  it('still refuses a line whose raw token does not carry the template literal', () => {
    const template = 'bootstrap_check_in(): com.apple.<*>';
    expect(
      admits(
        template,
        witnesses('bootstrap_check_in(): evil.com', 'bootstrap_check_in(): <HOSTNAME>'),
      ),
    ).toBe(false);
  });

  it('can only ever add an admission, never take one away', () => {
    // The masked rendering is the chain's reading and a placeholder is forgiven in it —
    // that is what the loose tier is for, and it is why a run template (whose
    // placeholders validate the tokens they cover) is read against the raw text alone.
    // What the raw witness must never do is refuse something the masked one admitted:
    // the gate's force is about *literals*, and a second witness may only supply one.
    expect(admits('disk <NUM> percent', witnesses('disk 10 percent', 'disk <NUM> percent'))).toBe(
      true,
    );
    expect(
      admits('host <HOSTNAME> up', witnesses('host foo-bar up', 'host <HYPHEN_HOST> up')),
    ).toBe(true);
    expect(admits('alpha beta', witnesses('alpha gamma', 'alpha gamma'))).toBe(false);
  });

  it('leaves a template that the masked text already admits untouched', () => {
    expect(
      admits(
        'session opened for <*> by <*>',
        witnesses('session opened for root by x', 'session opened for root by x'),
      ),
    ).toBe(true);
  });

  it('reads a run template against the line, because its placeholders cover spans', () => {
    expect(
      admits(
        'close, <*> bytes sent',
        witnesses('close, 1,190 bytes sent', 'close, <*> bytes sent'),
      ),
    ).toBe(true);
  });

  it('refuses when neither rendering can be read as the template', () => {
    expect(admits('alpha beta', witnesses('alpha gamma', 'alpha <WORD>'))).toBe(false);
  });
});
