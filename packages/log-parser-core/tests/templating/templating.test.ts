/**
 * Template compilation and canonicalisation.
 *
 * The strict/loose split is the mechanism that keeps LLM calls rare, so the
 * tests focus on the boundary between "this really is the same event" and "this
 * looks similar but is not".
 */
import { describe, it, expect } from 'vitest';
import { TemplateRegex, escapeRegExp } from '../../src/templating/TemplateRegex.js';
import {
  isPlaceholder,
  isWildcard,
  normalizeTemplateWhitespace,
  templateIdentity,
  toAbstractTemplate,
  tokenizeTemplate,
} from '../../src/templating/TemplateCanonicalizer.js';
import { DEFAULT_PLACEHOLDER_LEXICON } from '../../src/templating/PlaceholderLexicon.js';

describe('TemplateRegex', () => {
  it('matches a template whose literal ends in a backslash', () => {
    // HPC writes `psu failure\ ambient=28`. Escaping the literal and then rewriting
    // `\ ` into `\s+` turned the second half of the escaped backslash into whitespace,
    // so the compiled template stopped matching the line it was built from — found by
    // the standing self-consistency gate, not by a unit test.
    const regex = new TemplateRegex(String.raw`psu failure\ ambient=<NUM>`);
    expect(regex.matchLoose(String.raw`psu failure\ ambient=28`)).toBe(true);
    expect(regex.matchLoose(String.raw`psu failure ambient=28`)).toBe(false);
  });

  it('matches a wildcard template against concrete values', () => {
    const regex = new TemplateRegex('User <*> logged in from <IP>');
    expect(regex.matchStrict('User alice logged in from 192.168.1.1')).toBe(true);
    expect(regex.matchStrict('User bob logged in from 10.0.0.7')).toBe(true);
  });

  it('rejects a value that violates the placeholder type in strict mode', () => {
    const regex = new TemplateRegex('User <*> logged in from <IP>');
    // "not-an-ip" is a plausible token, but it is not an IP.
    expect(regex.matchStrict('User alice logged in from not-an-ip')).toBe(false);
    // Structure still holds, so the loose tier accepts it.
    expect(regex.matchLoose('User alice logged in from not-an-ip')).toBe(true);
    expect(regex.matchTier('User alice logged in from not-an-ip')).toBe('loose');
  });

  it('reads a run template the way the engine does', () => {
    // A run placeholder is not a regex: compiled as `\S+` it denies every member whose
    // field was rendered wider or narrower than the template's own width. The
    // self-consistency gate read this as 947 Proxifier lines contradicting their own
    // template, so membership now goes through the matcher that understands the
    // placeholder.
    const regex = new TemplateRegex('<*> bytes <+> sent, lifetime <*>');
    expect(regex.matchStrict('403 bytes sent, lifetime 00:01')).toBe(true);
    expect(regex.matchStrict('1,190 bytes (1.16 KB) sent, lifetime 00:02')).toBe(true);
    expect(regex.matchLoose('1,190 bytes (1.16 KB) sent, lifetime 00:02')).toBe(true);
    // A run has no looser reading, and the last literal still has to be last.
    expect(regex.matchTier('1,190 bytes (1.16 KB) sent, lifetime 00:02')).toBe('strict');
    expect(regex.matchTier('1,190 bytes (1.16 KB) sent')).toBe('none');
  });

  it('classifies the three tiers', () => {
    const regex = new TemplateRegex('Connection to <HOSTNAME>:<NUM> established');
    expect(regex.matchTier('Connection to db-1.example.com:5432 established')).toBe('strict');
    expect(regex.matchTier('Connection to db-1.example.com:notaport established')).toBe('loose');
    expect(regex.matchTier('Connecting to db-1.example.com:5432')).toBe('none');
  });

  it('handles every documented placeholder type', () => {
    const cases: ReadonlyArray<[string, string, string]> = [
      ['<IP>', '10.1.2.3', '10.1.2.999.4'],
      ['<NUM>', '-42.75', 'forty-two'],
      ['<HEX>', '0xdeadbeef', 'zzzz'],
      ['<UUID>', '550e8400-e29b-41d4-a716-446655440000', 'not-a-uuid'],
      ['<EMAIL>', 'ops@example.com', 'ops-at-example'],
      ['<TIMESTAMP>', '2026-12-12 16:01:19', 'yesterday'],
      ['<HOSTNAME>', 'node-1.cluster.local', 'node1'],
      ['<URL>', 'https://example.com/a?b=1', 'example.com'],
      ['<PATH>', '/var/log/app.log', 'var/log/app.log'],
    ];

    for (const [placeholder, good, bad] of cases) {
      const regex = new TemplateRegex(`field=${placeholder} end`);
      expect(regex.matchStrict(`field=${good} end`)).toBe(true);
      expect(regex.matchStrict(`field=${bad} end`)).toBe(false);
    }
  });

  it('reads an unknown placeholder name as literal text', () => {
    // Guessing that `<WHATEVER>` is a variable is how `<init>` — a stack frame —
    // becomes a wildcard and two frames become one event.
    const regex = new TemplateRegex('status=<WHATEVER> done');
    expect(regex.matchStrict('status=200 done')).toBe(false);
    expect(regex.matchStrict('status=<WHATEVER> done')).toBe(true);
  });

  it('treats a name registered in the lexicon as a variable', () => {
    // The extension point for a custom masking chain: the chain declares its names,
    // everything else stays literal.
    const lexicon = DEFAULT_PLACEHOLDER_LEXICON.withNames(['WHATEVER']);
    const regex = new TemplateRegex('status=<WHATEVER> done', { lexicon });
    expect(regex.matchStrict('status=200 done')).toBe(true);
  });

  it('anchors the pattern so prefix/suffix noise is rejected', () => {
    const regex = new TemplateRegex('task <NUM> done');
    expect(regex.matchStrict('prefix task 1 done')).toBe(false);
    expect(regex.matchStrict('task 1 done suffix')).toBe(false);
    expect(regex.matchStrict('  task 1 done  ')).toBe(true);
  });

  it('reads a key with nothing after it as an empty value', () => {
    // Linux reports one authentication failure with an empty `rhost=`: the field is
    // present and holds nothing. The template wrote `rhost=<*>`, and `<*>` says "a value
    // of any kind" — the empty string is one, while a bare `<*>` token still demands a
    // token. The reading is limited to a placeholder that ends a keyed token, because
    // that is the only place the empty string is a *value* rather than a missing token.
    const regex = new TemplateRegex('authentication failure rhost=<*> ruser= <*>');
    expect(regex.matchStrict('authentication failure rhost= ruser= root')).toBe(true);
    expect(regex.matchLoose('authentication failure rhost= ruser= root')).toBe(true);
  });

  it('reads the empty value in the middle of a line too', () => {
    // The key does not have to be the last token: `rhost=` can sit anywhere, and the
    // reading is about the token, not about the line's end.
    const regex = new TemplateRegex('login rhost=<*> from <IP>');
    expect(regex.matchStrict('login rhost= from 10.0.0.1')).toBe(true);
    expect(regex.matchStrict('login rhost=nomatch from 10.0.0.1')).toBe(true);
  });

  it('does not let a typed placeholder stand for nothing', () => {
    // `<NUM>` is a claim about the value as well as the position, and nothing is not a
    // number. Loose is the tier that forgives a type, so it admits the empty field and
    // the strict tier keeps its promise.
    const regex = new TemplateRegex('session uid=<NUM> end');
    expect(regex.matchStrict('session uid= end')).toBe(false);
    expect(regex.matchLoose('session uid= end')).toBe(true);
  });

  it('keeps a bare value placeholder demanding a token', () => {
    // The empty-value reading is not a licence to drop tokens: a `<*>` that stands as its
    // own token still needs one, or every template would match every line.
    const regex = new TemplateRegex('a <*> b');
    expect(regex.matchStrict('a b')).toBe(false);
    expect(regex.matchLoose('a b')).toBe(false);
  });

  it('does not read an empty field where the frame is not a key', () => {
    const regex = new TemplateRegex('count [<*>] done');
    expect(regex.matchStrict('count [] done')).toBe(false);
    expect(regex.matchLoose('count [] done')).toBe(false);
  });

  it('is case-sensitive for literal text', () => {
    const regex = new TemplateRegex('ERROR <*>');
    expect(regex.matchStrict('ERROR boom')).toBe(true);
    expect(regex.matchStrict('error boom')).toBe(false);
  });

  it('collapses redundant whitespace in both template and input', () => {
    const regex = new TemplateRegex('a   <*>    b');
    expect(regex.template).toBe('a <*> b');
    expect(regex.matchStrict('a     x     b')).toBe(true);
  });

  it('records placeholder order', () => {
    const regex = new TemplateRegex('a <IP> b <*> c');
    expect(regex.placeholders).toEqual(['', 'IP', '', '*', '']);
  });

  it('escapes regex metacharacters in literal segments', () => {
    const regex = new TemplateRegex('path [x] (y) {z} $ ^ * + ? | . end');
    expect(regex.matchStrict('path [x] (y) {z} $ ^ * + ? | . end')).toBe(true);
  });

  it('escapes a literal string predictably', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
  });
});

describe('TemplateCanonicalizer', () => {
  it('detects placeholders and wildcards', () => {
    expect(isPlaceholder('<IP>')).toBe(true);
    expect(isPlaceholder('<>')).toBe(false);
    expect(isPlaceholder('IP')).toBe(false);
    expect(isWildcard('<*>')).toBe(true);
    expect(isWildcard('<IP>')).toBe(false);
  });

  it('abstracts every typed placeholder to <*>', () => {
    expect(toAbstractTemplate('User <*> logged in from <IP>')).toBe('User <*> logged in from <*>');
    expect(toAbstractTemplate('a <UUID> b <PATH> c')).toBe('a <*> b <*> c');
  });

  it('leaves already-abstract templates unchanged', () => {
    const abstract = 'a <*> b <*> c';
    expect(toAbstractTemplate(abstract)).toBe(abstract);
  });

  it('normalizes whitespace', () => {
    expect(normalizeTemplateWhitespace('  a   b  c  ')).toBe('a b c');
  });

  it('optionally collapses consecutive placeholders', () => {
    expect(toAbstractTemplate('a <*> <*> b', { collapseConsecutive: true })).toBe('a <*> b');
    expect(toAbstractTemplate('a <*> <*> b')).toBe('a <*> <*> b');
  });

  it('keeps aggregation identity independent of placeholder type', () => {
    expect(templateIdentity('User <*> from <IP>')).toBe(
      templateIdentity('User <*> from <HOSTNAME>'),
    );
    expect(templateIdentity('User <*> from <IP>')).not.toBe(templateIdentity('User <*> to <IP>'));
  });

  it('tokenizes on whitespace and drops empties', () => {
    expect(tokenizeTemplate('  a   b ')).toEqual(['a', 'b']);
    expect(tokenizeTemplate('')).toEqual([]);
  });
});

describe('templateIdentity — vocabulary-aware', () => {
  it('abstracts a caller-defined placeholder type as well as a built-in one', () => {
    const lexicon = DEFAULT_PLACEHOLDER_LEXICON.withNames(['ORDER_ID']);
    expect(templateIdentity('order <ORDER_ID> paid', lexicon)).toBe('order <*> paid');
    expect(templateIdentity('from <IP> paid')).toBe('from <*> paid');
  });

  it('keeps a literal angle run in the identity', () => {
    expect(templateIdentity('at Thread.run(<init>)')).toBe('at Thread.run(<init>)');
  });
});
