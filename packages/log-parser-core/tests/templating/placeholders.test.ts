import { describe, expect, it } from 'vitest';

import {
  HAS_PLACEHOLDER,
  PLACEHOLDER_TOKEN,
  countPlaceholderTokens,
  countPlaceholders,
  templateTokens,
} from '../../src/templating/placeholders.js';

describe('templateTokens', () => {
  it('splits on any run of whitespace and drops empty segments', () => {
    expect(templateTokens('  user   <*>  login ')).toEqual(['user', '<*>', 'login']);
  });

  it('returns no tokens for an empty template', () => {
    expect(templateTokens('')).toEqual([]);
  });
});

describe('countPlaceholders', () => {
  it('counts whole-token placeholders', () => {
    expect(countPlaceholders('session closed for user <*>')).toBe(1);
    expect(countPlaceholders('<*> <*> <*>')).toBe(3);
  });

  it('counts partial placeholders inside a token', () => {
    // `core.<NUM>` is a variable with a constant prefix; treating it as a
    // literal would let a narrowing proposal look like a no-op.
    expect(countPlaceholders('address core.<NUM> up')).toBe(1);
    // A trailing comma does not detach the placeholder from its token, so both
    // comma-joined values count.
    expect(countPlaceholders('<NUM>, <NUM>')).toBe(2);
  });

  it('returns zero for a fully literal template', () => {
    expect(countPlaceholders('user root logged in')).toBe(0);
  });

  it('agrees with counting over pre-split tokens', () => {
    const template = 'disk <*> usage <NUM> pct';
    expect(countPlaceholderTokens(templateTokens(template))).toBe(countPlaceholders(template));
  });
});

describe('patterns', () => {
  it('PLACEHOLDER_TOKEN requires the whole token to be a placeholder', () => {
    expect(PLACEHOLDER_TOKEN.test('<*>')).toBe(true);
    expect(PLACEHOLDER_TOKEN.test('core.<NUM>')).toBe(false);
  });

  it('HAS_PLACEHOLDER accepts a placeholder anywhere in the token', () => {
    expect(HAS_PLACEHOLDER.test('core.<NUM>')).toBe(true);
    expect(HAS_PLACEHOLDER.test('core.NUM')).toBe(false);
  });
});
