/**
 * Regex-independent matching for oversized templates.
 *
 * V8 refuses huge regex sources and deep captures; these tests pin the fallback's
 * grammar against the same conventions {@link TemplateRegex} uses so an
 * oversized line is answered instead of crashing the pipeline.
 */
import { describe, it, expect } from 'vitest';
import {
  TokenPatternMatcher,
  TokenTemplateMatcher,
  extractTokenParameters,
  isRegExpOverflowError,
} from '../../src/templating/TokenTemplate.js';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  PlaceholderLexicon,
} from '../../src/templating/PlaceholderLexicon.js';
import { TemplateRegex } from '../../src/templating/TemplateRegex.js';

describe('isRegExpOverflowError', () => {
  it('recognises the two V8 limits and rejects other errors', () => {
    expect(
      isRegExpOverflowError(
        new SyntaxError('Invalid regular expression: /xxxx/: Regular expression too large'),
      ),
    ).toBe(true);
    expect(
      isRegExpOverflowError(new SyntaxError('Invalid regular expression: /a/: Stack overflow')),
    ).toBe(true);
    expect(isRegExpOverflowError(new RangeError('Maximum call stack size exceeded'))).toBe(true);
    expect(isRegExpOverflowError(new SyntaxError('Invalid regular expression: /(/'))).toBe(false);
    expect(isRegExpOverflowError(new Error('boom'))).toBe(false);
    expect(isRegExpOverflowError(null)).toBe(false);
  });
});

describe('TokenPatternMatcher', () => {
  const strict = (token: string): TokenPatternMatcher =>
    new TokenPatternMatcher(token, DEFAULT_PLACEHOLDER_LEXICON, true);
  const loose = (token: string): TokenPatternMatcher =>
    new TokenPatternMatcher(token, DEFAULT_PLACEHOLDER_LEXICON, false);

  it('matches a literal token exactly and captures nothing', () => {
    const matcher = strict('hello');
    expect(matcher.test('hello')).toBe(true);
    expect(matcher.test('hellO')).toBe(false);
    expect(matcher.capture('hello')).toEqual([]);
    expect(matcher.capture('other')).toBeNull();
    expect(matcher.names).toEqual([]);
    expect(matcher.spansMultiple).toBe(false);
  });

  it('validates placeholder types in strict mode and accepts any value in loose mode', () => {
    const typed = strict('id=<NUM>');
    expect(typed.names).toEqual(['NUM']);
    expect(typed.test('id=42')).toBe(true);
    expect(typed.test('id=abc')).toBe(false);
    expect(loose('id=<NUM>').test('id=abc')).toBe(true);
    expect(typed.capture('id=42')).toEqual(['42']);
    expect(typed.capture('id=abc')).toBeNull();
  });

  it('accepts an empty keyed wildcard in both modes and a loose keyed typed field', () => {
    expect(strict('key=<*>').test('key=')).toBe(true);
    expect(loose('key=<*>').test('key=')).toBe(true);
    expect(strict('key=<NUM>').test('key=')).toBe(false);
    expect(loose('key=<NUM>').test('key=')).toBe(true);
    expect(strict('key=<*>').capture('key=')).toEqual(['']);
  });

  it('treats an unknown placeholder name as literal text', () => {
    const matcher = strict('<unknown>');
    expect(matcher.names).toEqual([]);
    expect(matcher.test('<unknown>')).toBe(true);
    expect(matcher.test('123')).toBe(false);
  });

  it('matches adjacent placeholders and captures each value', () => {
    const matcher = strict('<*><*>');
    expect(matcher.test('ab')).toBe(true);
    expect(matcher.test('a')).toBe(false);
    expect(matcher.capture('ab')).toEqual(['a', 'b']);
  });

  it('walks segments structurally when the token regex is too large', () => {
    const prefix = 'p'.repeat(50_000);
    const matcher = strict(`${prefix}=<NUM>`);
    expect(matcher.spansMultiple).toBe(false);
    expect(matcher.test(`${prefix}=123`)).toBe(true);
    expect(matcher.test(`${prefix}=abc`)).toBe(false);
    expect(matcher.test(`q${prefix}=123`)).toBe(false);
    expect(matcher.capture(`${prefix}=123`)).toEqual(['123']);
  });

  it('backtracks past a literal occurrence that cannot complete the token', () => {
    const matcher = strict('a=<*>b');
    expect(matcher.capture('a=xbyb')).toEqual(['xby']);
    expect(matcher.capture('a=x')).toBeNull();
    const typed = strict('<NUM>:');
    expect(typed.capture('12:')).toEqual(['12']);
    expect(typed.capture('12:34:')).toBeNull();
  });

  it('rethrows a malformed custom placeholder pattern', () => {
    const broken = new PlaceholderLexicon([{ name: 'BAD', pattern: '(' }]);
    expect(() => new TokenPatternMatcher('<BAD>', broken, true)).toThrow(SyntaxError);
  });

  it('flags placeholders that can span whitespace', () => {
    expect(strict('<ALPHA_DATE>').spansMultiple).toBe(true);
    expect(strict('<NUM>').spansMultiple).toBe(false);
  });
});

describe('TokenTemplateMatcher', () => {
  it('matches an empty template only against blank lines', () => {
    const matcher = new TokenTemplateMatcher('');
    expect(matcher.matches('')).toBe(true);
    expect(matcher.matches('   ')).toBe(true);
    expect(matcher.matches('x')).toBe(false);
  });

  it('matches multi-token templates and rejects a missing token', () => {
    const matcher = new TokenTemplateMatcher('user <*> logged in from <IP>');
    expect(matcher.matches('user alice logged in from 10.0.0.1')).toBe(true);
    expect(matcher.matches('user alice logged in')).toBe(false);
    expect(new TokenTemplateMatcher('user <IP>', { strict: false }).matches('user nope')).toBe(
      true,
    );
    expect(new TokenTemplateMatcher('user <IP>').matches('user nope')).toBe(false);
  });

  it('lets a whitespace-bearing placeholder consume several line tokens', () => {
    const matcher = new TokenTemplateMatcher('<ALPHA_DATE> end');
    expect(matcher.matches('Mon Jan 1 12:00:00 2024 end')).toBe(true);
    expect(matcher.matches('not a date end')).toBe(false);
  });
});

describe('extractTokenParameters', () => {
  it('captures placeholder values in template order', () => {
    expect(extractTokenParameters('user <*> from <IP>', 'user alice from 10.0.0.1')).toEqual([
      { value: 'alice', maskName: '*' },
      { value: '10.0.0.1', maskName: 'IP' },
    ]);
    expect(extractTokenParameters('literal only', 'literal only')).toEqual([]);
  });

  it('returns null when the token counts cannot align', () => {
    expect(extractTokenParameters('<ALPHA_DATE> end', 'Mon Jan 1 12:00:00 2024 end')).toBeNull();
    expect(extractTokenParameters('id=<NUM>', 'id=abc')).toBeNull();
  });

  it('handles empty template and line and captures several placeholders in one token', () => {
    expect(extractTokenParameters('', '')).toEqual([]);
    expect(extractTokenParameters('', 'x')).toBeNull();
    expect(extractTokenParameters('<*>:<*>', '10:20')).toEqual([
      { value: '10', maskName: '*' },
      { value: '20', maskName: '*' },
    ]);
    expect(extractTokenParameters('<*>,', 'abc')).toBeNull();
  });
});

describe('TemplateRegex overflow fallback', () => {
  it('rethrows a malformed custom placeholder pattern', () => {
    const broken = new PlaceholderLexicon([{ name: 'BAD', pattern: '(' }]);
    expect(() => new TemplateRegex('x <BAD> y', { lexicon: broken })).toThrow(SyntaxError);
  });

  it('matches a template whose literal exceeds the regex source limit', () => {
    const literal = 'x'.repeat(50_000);
    const regex = new TemplateRegex(literal);
    expect(regex.matchStrict(literal)).toBe(true);
    expect(regex.matchStrict(`${'x'.repeat(49_999)}y`)).toBe(false);
    expect(regex.matchLoose(literal)).toBe(true);
    expect(regex.matchTier(literal)).toBe('strict');
  });

  it('matches a template with thousands of placeholders without compiling one regex', () => {
    const template = Array.from({ length: 5000 }, () => '<*>').join(' ');
    const regex = new TemplateRegex(template);
    const line = Array.from({ length: 5000 }, (_, index) => `v${index}`).join(' ');
    expect(regex.matchStrict(line)).toBe(true);
    expect(regex.matchStrict('short')).toBe(false);
    expect(regex.matchLoose(line)).toBe(true);
  });
});
