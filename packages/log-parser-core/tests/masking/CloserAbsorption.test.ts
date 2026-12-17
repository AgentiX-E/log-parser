/**
 * Closer absorption: a `>` with no opener inside its token belongs to the value.
 *
 * Loghub-2.0's annotators read `maxContainerCapability: <memory:8192, vCores:32>`
 * as `… vCores:<*>` — the outer `>` is swallowed by the value, not kept as literal
 * text. The engine used to keep it (`vCores:<NUM>>`), which cost 148 Hadoop lines
 * and 42 Mac lines their template. Measured against all 32,000 annotations, the
 * reading wins 190 token positions and breaks 11 (`benchmark/annotation-claims.ts`),
 * so the cases below are the 11 as regression tests and the 190 as the reason.
 */
import { describe, it, expect } from 'vitest';
import {
  CLOSER_ABSORPTION_NAME,
  CloserAbsorptionNormalizer,
  absorbTrailingCloser,
} from '../../src/masking/CloserAbsorption.js';

const normalizer = new CloserAbsorptionNormalizer();

describe('absorbTrailingCloser', () => {
  it('drops a closer that has no opener in the same token', () => {
    expect(absorbTrailingCloser('vCores:<NUM>>')).toBe('vCores:<NUM>');
  });

  it('drops the closer even when punctuation follows it', () => {
    expect(absorbTrailingCloser('<NUM>>.')).toBe('<NUM>.');
  });

  it('keeps a closer that closes an opener in the same token', () => {
    expect(absorbTrailingCloser('<memory:<NUM>,')).toBe('<memory:<NUM>,');
    expect(absorbTrailingCloser('(pid=<NUM>)')).toBe('(pid=<NUM>)');
  });

  it('leaves a token with no placeholder alone', () => {
    expect(absorbTrailingCloser('1>0')).toBe('1>0');
    expect(absorbTrailingCloser('a>b')).toBe('a>b');
  });

  it('leaves a token with no closer alone', () => {
    expect(absorbTrailingCloser('vCores:<NUM>')).toBe('vCores:<NUM>');
    expect(absorbTrailingCloser('size=<NUM>,')).toBe('size=<NUM>,');
  });

  it('treats the generic wildcard as a placeholder', () => {
    expect(absorbTrailingCloser('<*>>')).toBe('<*>');
  });

  it('is idempotent', () => {
    const once = absorbTrailingCloser('vCores:<NUM>>');
    expect(absorbTrailingCloser(once)).toBe(once);
  });

  it('absorbs only the closer whose opener is missing', () => {
    // The first `>` closes `<list`; the second has nothing left to close.
    expect(absorbTrailingCloser('<list:<NUM>>>')).toBe('<list:<NUM>>');
  });

  it('keeps a trailing closer that is not adjacent to a placeholder and has no literal opener', () => {
    // `[NSTextField:<HEX>]>` carries a `]` between the value and the closer: the
    // annotation keeps the `>` as the constraint line's own punctuation.
    expect(absorbTrailingCloser('H:[NSTextField:<HEX>]>')).toBe('H:[NSTextField:<HEX>]>');
  });
});

describe('CloserAbsorptionNormalizer', () => {
  it('names itself so a snapshot can say which normalizer ran', () => {
    expect(normalizer.name).toBe(CLOSER_ABSORPTION_NAME);
  });

  it('returns the same array identity when nothing changed', () => {
    const tokens = ['a', 'b', 'c'];
    const result = normalizer.normalize(tokens, '<*>');
    expect(result.tokens).toBe(tokens);
    expect(result.changes).toEqual([]);
  });

  it('reports each change it makes', () => {
    const result = normalizer.normalize(['vCores:<NUM>>', '<NUM>>.'], '<*>');
    expect(result.tokens).toEqual(['vCores:<NUM>', '<NUM>.']);
    expect(result.changes).toEqual(['vCores:<NUM>> -> vCores:<NUM>', '<NUM>>. -> <NUM>.']);
  });

  it('omits the change descriptions when asked not to collect them', () => {
    const result = normalizer.normalize(['vCores:<NUM>>'], '<*>', false);
    expect(result.tokens).toEqual(['vCores:<NUM>']);
    expect(result.changes).toEqual([]);
  });

  it('accepts the parameter string the miner passes', () => {
    const result = normalizer.normalize(['vCores:<*>>'], '<*>');
    expect(result.tokens).toEqual(['vCores:<*>']);
  });

  it('leaves an empty sequence alone', () => {
    expect(normalizer.normalize([], '<*>').tokens).toEqual([]);
  });
});
