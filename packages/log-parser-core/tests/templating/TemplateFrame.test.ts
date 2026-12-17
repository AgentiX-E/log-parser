/**
 * Frame completion: what a wildcard must keep.
 *
 * Every case here is a template the engine actually produced on Loghub-2.0, or a
 * near neighbour of one, because the rule exists to fix measurements rather than to
 * satisfy an intuition. The two halves of the contract are:
 *
 * 1. a frame every observation shares is kept (`rhost=<*>`, `<*>,`, `(<*>)`);
 * 2. a frame the observations do not share — or one that only describes the *shape*
 *    of a value — is not invented (`<*>`, `<*>:<*>`).
 */
import { describe, it, expect } from 'vitest';
import {
  enrichTemplateTokens,
  enrichWildcard,
  literalSkeleton,
} from '../../src/templating/TemplateFrame.js';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  PlaceholderLexicon,
} from '../../src/templating/PlaceholderLexicon.js';

describe('enrichWildcard — key frames', () => {
  it('keeps a key the observations agree on, whatever the value type', () => {
    // OpenSSH, 384 lines: the engine wildcarded the whole token and lost `rhost=`.
    expect(enrichWildcard(['rhost=<IP>', 'rhost=<HOSTNAME>'])).toBe('rhost=<*>');
  });

  it('keeps a key when only one value was observed', () => {
    // The template already says the position varies; the sample being uniform does
    // not make the key any less literal. OpenSSH's `user=` frame was lost to a rule
    // that refused single-value evidence.
    expect(enrichWildcard(['user=root'])).toBe('user=<*>');
  });

  it('refuses when the keys differ', () => {
    expect(enrichWildcard(['rhost=<IP>', 'user=<HOSTNAME>'])).toBe('<*>');
  });

  it('refuses when an observation has no key at all', () => {
    expect(enrichWildcard(['rhost=<IP>', '<HOSTNAME>'])).toBe('<*>');
  });

  it('refuses a key that would slice a value instead of a keyword', () => {
    // `<NUM>:<NUM>` hides a placeholder before the `:`, so the "key" is a fragment
    // of the value, not text the event spells out.
    expect(enrichWildcard(['<NUM>:<NUM>', '<NUM>:<NUM>'])).toBe('<*>');
  });

  it('refuses a partly masked value whose masking did not close on a boundary', () => {
    // Thunderbird's `msgid=<<NUM>.jA9J1UvC004306@eadmin1>,` — keeping `msgid=` here
    // produced `msgid=<*>`, a template no annotation contains, and cost 0.6pp.
    expect(enrichWildcard(['msgid=<<NUM>.jA9J1UvC004306@eadmin1>,'])).toBe('<*>');
  });

  it('refuses a key with nothing after it', () => {
    expect(enrichWildcard(['rhost=', 'rhost='])).toBe('<*>');
  });

  it('keeps the literal that closes a keyed value', () => {
    // Linux, 122 lines: `session opened for user <*> by (uid=<*>)`. The `)` is part
    // of the token, not part of the value, and `(uid=<*>` is a template no line and
    // no annotation contains — Drain had already widened the value, so the frame rule
    // was the only thing that could have dropped it.
    expect(enrichWildcard(['(uid=<NUM>)'])).toBe('(uid=<*>)');
    expect(enrichWildcard(['(uid=<NUM>)', '(uid=<NUM>)'])).toBe('(uid=<*>)');
    expect(enrichWildcard(['(uid=<NUM>),', '(uid=<NUM>),'])).toBe('(uid=<*>),');
  });

  it('keeps the key alone when the value has internal structure', () => {
    // OpenSSH, 384 lines: `rhost=<IP>.dynamic-<HOSTNAME>` and `rhost=<IP>` in one
    // cluster. The reverse proxy suffix is part of the value, so the frame is `rhost=`
    // and the wildcard absorbs the rest — the `rhost=` family is the largest single
    // OpenSSH loss when the key is dropped.
    expect(enrichWildcard(['rhost=<IP>.dynamic-<HOSTNAME>', 'rhost=<IP>'])).toBe('rhost=<*>');
  });

  it('refuses when the closing literal differs between observations', () => {
    expect(enrichWildcard(['(uid=<NUM>)', '(uid=<NUM>]'])).toBe('<*>');
  });

  it('drops a value-text tail instead of the shared key', () => {
    // Linux, 117 lines: `rhost=218.188.2.4` and `rhost=<HEX>.virtua.com.br` share a
    // cluster and the oracle keeps `rhost=<*>`. The domain suffix is value text, so
    // the frame is the key alone rather than no frame at all.
    expect(enrichWildcard(['rhost=<IP>', 'rhost=<HEX>.virtua.com.br'])).toBe('rhost=<*>');
    expect(enrichWildcard(['rhost=<HEX>.virtua.com.br', 'rhost=<IP>'])).toBe('rhost=<*>');
    expect(
      enrichWildcard(['rhost=<IP>', 'rhost=<HOSTNAME>', 'rhost=<HEX>.virtua.com.br', 'rhost=']),
    ).toBe('rhost=<*>');
  });

  it('refuses to cut an unmasked value at the key', () => {
    // Nothing in `(uid=0)` says where the value ends, and cutting at the key would
    // emit `(uid=<*>`, which describes no line. A value-ish tail is the only case the
    // key may consume the whole remainder. The bracket pair still frames it — the pair
    // says where the value stops, which is the question the key could not answer.
    expect(enrichWildcard(['(uid=0)', '(uid=1000)'])).toBe('(<*>)');
    expect(enrichWildcard(['tty=NODEVssh', 'tty=NODEVpts'])).toBe('tty=<*>');
  });

  it('keeps the quotes around a quoted keyed value', () => {
    // Android, 52 lines: `tag="RILJ_ACK_WL",` varies while the key, the quotes and the
    // list comma are fixed. The annotation writes `tag="<*>",`, not `<*>,`.
    expect(enrichWildcard(['tag="RILJ_ACK_WL",', 'tag="*launch*",'])).toBe('tag="<*>",');
    expect(enrichWildcard(["label='foo';", "label='bar';"])).toBe("label='<*>';");
  });

  it('does not treat a colon as a key separator', () => {
    // Proxifier writes `localhost:80`; reading that as key `localhost:` turned one
    // value into a frame and cost 1.5pp FTA.
    expect(enrichWildcard(['<HOSTNAME>:<NUM>', '<HOSTNAME>:<NUM>'])).toBe('<*>');
  });
});

describe('enrichWildcard — skeletons', () => {
  it('keeps the delimiters around a single value', () => {
    expect(enrichWildcard(['[<BRACKET_ID>]', '[<BRACKET_ID>]'])).toBe('[<*>]');
    expect(enrichWildcard(['<IP>,', '<HOSTNAME>,'])).toBe('<*>,');
    expect(enrichWildcard(['(<IP>)', '(<HOSTNAME>)'])).toBe('(<*>)');
  });

  it('keeps a bracket pair around a value no marker isolated', () => {
    // Thunderbird, 17 lines: every `PCI Interrupt Link` names a different link and the
    // annotation keeps the brackets — `[<*>]`. The masking chain cannot write this: it
    // sees one line at a time, and `LNKA` carries neither a digit nor an underscore for
    // `BRACKET_ID` to claim. The frame stage can, because the disagreement between the
    // cluster's own members *is* the evidence that the inside is a value.
    expect(enrichWildcard(['[LNKA]', '[LNKB]'])).toBe('[<*>]');
    expect(enrichWildcard(['[Thunderbird_A8]', '[Thunderbird_B8]'])).toBe('[<*>]');
    expect(enrichWildcard(['(abc)', '(def)'])).toBe('(<*>)');
  });

  it('can be switched off, which is how its gain is priced', () => {
    const lexicon = DEFAULT_PLACEHOLDER_LEXICON;
    expect(enrichWildcard(['[LNKA]', '[LNKB]'], lexicon, { bracketFrame: false })).toBe('<*>');
    expect(enrichWildcard(['[LNKA]', '[LNKB]'], lexicon, { bracketFrame: true })).toBe('[<*>]');
    // The switch is scoped: a frame a marker isolated is not a bracket reading.
    expect(
      enrichWildcard(['[<BRACKET_ID>]', '[<BRACKET_ID>]'], lexicon, { bracketFrame: false }),
    ).toBe('[<*>]');
  });

  it('refuses punctuation that does not come as a pair', () => {
    // One-sided widening is the shape three measurements rejected: a trailing `:` or `]`
    // is part of the value's own text on Thunderbird and Proxifier, and an alphanumeric
    // affix is a word, not structure.
    expect(enrichWildcard(['LNKA:', 'LNKB:'])).toBe('<*>');
    expect(enrichWildcard(['alpha', 'beta'])).toBe('<*>');
    expect(enrichWildcard(['[a', '[b'])).toBe('<*>');
    expect(enrichWildcard(['a]', 'b]'])).toBe('<*>');
    // A pair with nothing inside is a token, not a frame around a value.
    expect(enrichWildcard(['[]', '[]'])).toBe('<*>');
  });

  it('keeps literal text in front of a single value', () => {
    // BGL: `dcbf.........<NUM>` — the dotted prefix is text, not value shape.
    expect(enrichWildcard(['dcbf.........<NUM>', 'dcbf.........<NUM>'])).toBe('dcbf.........<*>');
  });

  it('refuses a frame that spans several values', () => {
    // Proxifier's `lifetime 00:02` is a *shape*, and the oracle calls the whole
    // token `<*>`.
    expect(enrichWildcard(['<NUM>:<NUM>', '<NUM>:<NUM>'])).toBe('<*>');
    expect(enrichWildcard(['<NUM>/<NUM>/<NUM>', '<NUM>/<NUM>/<NUM>'])).toBe('<*>');
  });

  it('refuses when the literal segments differ', () => {
    expect(enrichWildcard(['a<IP>', 'b<IP>'])).toBe('<*>');
  });

  it('refuses when the segment count differs', () => {
    expect(enrichWildcard(['<IP>,', '<IP>'])).toBe('<*>');
  });

  it('refuses when the same segments carry different numbers of placeholders', () => {
    // `a<init>b` has the same three segments as `a<IP>b`, but `<init>` is literal
    // text, so the two do not describe one frame.
    expect(enrichWildcard(['a<IP>b', 'a<init>b'])).toBe('<*>');
  });

  it('refuses when a placeholder is literal text in one observation only', () => {
    // `<init>` is not in the vocabulary, so `x[<init>]` has no placeholder at all
    // while `x[<NUM>]` does. The two are not the same skeleton.
    const lexicon = new PlaceholderLexicon([{ name: 'NUM', pattern: String.raw`\d+` }]);
    expect(lexicon.isPlaceholderToken('<init>')).toBe(false);
    expect(enrichWildcard(['x[<init>]', 'x[<NUM>]'], lexicon)).toBe('<*>');
  });

  it('yields a bare wildcard when there is nothing observed', () => {
    expect(enrichWildcard([])).toBe('<*>');
    expect(enrichWildcard(['', ''])).toBe('<*>');
  });
});

describe('enrichWildcard — trailing delimiters', () => {
  it('keeps the comma after a value whose own text never repeats', () => {
    // Windows, 558 lines: 277 distinct package identities, every one of them ending
    // with the comma the annotation keeps. No skeleton can match here, because the
    // unmasked part of the value differs, yet the comma is not part of that value.
    expect(
      enrichWildcard([
        'Package_for_KB3121255~<HEX>~amd64~~<IP>,',
        'Microsoft-Hyper-V-Integration-Services-Package~<HEX>~amd64~~<NUM>.<NUM>.<NUM>.<NUM>,',
      ]),
    ).toBe('<*>,');
  });

  it('does not keep the bracket that closes a placeholder', () => {
    // `<IP>` and `<HOSTNAME>` share a trailing `>`, but that `>` is the marker's, and
    // `a<IP>`/`b<IP>` share it too: keeping it would invent `<*>>`.
    expect(enrichWildcard(['<IP>', '<HOSTNAME>'])).toBe('<*>');
    expect(enrichWildcard(['a<IP>', 'b<IP>'])).toBe('<*>');
    expect(enrichWildcard(['Package~<HEX>~<IP>', 'Other~<HEX>~<HOSTNAME>'])).toBe('<*>');
  });

  it('keeps only the delimiter that follows the marker', () => {
    // The run the observations share is `>,`; only the comma is structure.
    expect(enrichWildcard(['Package~<HEX>~<IP>,', 'Other~<HEX>~<HOSTNAME>,'])).toBe('<*>,');
  });

  it('refuses when the observations end differently', () => {
    expect(enrichWildcard(['a<IP>,', 'b<IP>;'])).toBe('<*>');
    expect(enrichWildcard(['a<IP>,', 'b<IP>'])).toBe('<*>');
  });

  it('keeps a trailing period after a placeholder but not after a literal word', () => {
    expect(enrichWildcard(['<IP>.', '<HOSTNAME>.'])).toBe('<*>.');
    expect(enrichWildcard(['secs.', 'mins.'])).toBe('<*>');
  });

  it('refuses a token that is nothing but delimiters', () => {
    // A value must keep at least one character of its own, or there is nothing left
    // for the wildcard to stand for.
    expect(enrichWildcard([',', ','])).toBe('<*>');
    expect(enrichWildcard([',', ';'])).toBe('<*>');
  });

  it('keeps at most four delimiters', () => {
    expect(enrichWildcard(['a;;;;;;', 'b;;;;;;'])).toBe('<*>;;;;');
  });

  it('leaves the closing brackets and the colon to the value', () => {
    // Measured, not assumed: admitting `:` and the closing brackets cost Thunderbird
    // 1.1pp GA and Proxifier 1.6pp FTA, because there those characters are part of
    // the value's own shape rather than delimiters around it.
    expect(enrichWildcard(['A:<NUM>]', 'B:<NUM>]'])).toBe('<*>');
    expect(enrichWildcard(['A:<NUM>', 'B:<NUM>'])).toBe('<*>');
  });
});

describe('enrichTemplateTokens', () => {
  it('only rewrites wildcard positions', () => {
    const tokens = ['session', 'from', '<*>', 'to', 'rhost=<*>', '<IP>'];
    const members = [
      ['session', 'from', 'a=1', 'to', 'rhost=<IP>', '<IP>'],
      ['session', 'from', 'a=2', 'to', 'rhost=<HOSTNAME>', '<IP>'],
    ];
    expect(enrichTemplateTokens(tokens, members)).toEqual([
      'session',
      'from',
      'a=<*>',
      'to',
      'rhost=<*>',
      '<IP>',
    ]);
  });

  it('leaves a position alone when a member is shorter than the template', () => {
    // A member whose token count disagrees is not evidence for that position; the
    // caller rejects such a cluster, and this function must not guess.
    const tokens = ['a', '<*>'];
    const members = [['a', 'x=1'], ['a']];
    expect(enrichTemplateTokens(tokens, members)).toEqual(['a', 'x=<*>']);
  });

  it('keeps a frame whose sibling spelling was never masked', () => {
    // BGL writes one event two ways: `LOGIN chdir(/p/gb2/…)` masks as a path, and
    // `LOGIN chdir(pwd)` masks as nothing at all. Requiring a marker in *every* member
    // refused the pair, so the whole token became `<*>` and `chdir(` — which the
    // annotation keeps — disappeared from 18 lines.
    const tokens = ['ciod:', 'LOGIN', '<*>', 'failed:'];
    const members = [
      ['ciod:', 'LOGIN', 'chdir(<PATH>)', 'failed:'],
      ['ciod:', 'LOGIN', 'chdir(pwd)', 'failed:'],
    ];
    expect(enrichTemplateTokens(tokens, members)).toEqual([
      'ciod:',
      'LOGIN',
      'chdir(<*>)',
      'failed:',
    ]);
  });

  it('refuses a frame when a member does not sit inside it', () => {
    // The same licence must not merge two different events: a member that does not
    // start with the frame's literal is a counter-example, not an unmasked value.
    const tokens = ['<*>'];
    const members = [['chdir(<PATH>)'], ['open(/tmp)']];
    expect(enrichTemplateTokens(tokens, members)).toEqual(['<*>']);
  });

  it('refuses a frame when the only member content is the frame itself', () => {
    // `chdir()` carries no value, so "frame + empty middle" is not an observation of a
    // value inside the frame; widening it would produce `chdir(<*>)` from a line that
    // does not contain one.
    const tokens = ['<*>'];
    const members = [['chdir(<PATH>)'], ['chdir()']];
    expect(enrichTemplateTokens(tokens, members)).toEqual(['<*>']);
  });

  it('returns the template unchanged when there is no wildcard', () => {
    expect(enrichTemplateTokens(['a', 'b'], [['a', 'b']])).toEqual(['a', 'b']);
  });
});

describe('enrichWildcard — nothing to keep', () => {
  it('returns a bare wildcard when the values share no frame at all', () => {
    // No key, no skeleton, no trailing delimiter: the two values have nothing in common
    // but their position, and a frame would be invented.
    expect(enrichWildcard(['foo', 'bar'])).toBe('<*>');
    expect(enrichWildcard([])).toBe('<*>');
  });
});

describe('literalSkeleton — is this the same text, or the same value twice?', () => {
  it('reads two maskings of one value as one skeleton', () => {
    // The pair that must never separate a cluster: same literal, different placeholder.
    expect(literalSkeleton('rhost=<IP>')).toBe(literalSkeleton('rhost=<HOSTNAME>'));
    expect(literalSkeleton('<IP>:<NUM>')).toBe(literalSkeleton('<HOSTNAME>:<NUM>'));
  });

  it('reads different text around a value as two skeletons', () => {
    // Linux, 1 line: `by LOGIN(uid=0)` is not `by (uid=0)`, and the annotation says so.
    expect(literalSkeleton('LOGIN(uid=<NUM>)')).not.toBe(literalSkeleton('(uid=<NUM>)'));
    // A field that carries no value at all is a different statement too.
    expect(literalSkeleton('rhost=')).not.toBe(literalSkeleton('rhost=<IP>'));
  });

  it('keeps a token the vocabulary does not recognise as a literal', () => {
    // `<init>` is a word in a Zookeeper line, not a placeholder: only the lexicon decides.
    expect(literalSkeleton('<init>')).toBe('<init>');
    const lexicon = new PlaceholderLexicon([]);
    expect(literalSkeleton('<IP>', lexicon)).toBe('<IP>');
  });

  it('handles a token with several placeholders and mixed literals', () => {
    expect(literalSkeleton('(uid=<NUM>,gid=<NUM>)')).toBe(literalSkeleton('(uid=<IP>,gid=<NUM>)'));
    expect(literalSkeleton('(uid=<NUM>,gid=<NUM>)')).not.toBe(
      literalSkeleton('(uid=<NUM>):gid=<NUM>'),
    );
  });
});
