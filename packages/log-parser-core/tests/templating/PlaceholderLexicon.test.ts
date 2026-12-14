/**
 * The placeholder vocabulary is the contract between the masking chain, the
 * template compiler and the adoption gate. These tests pin the three properties
 * that contract needs, and the drift between the four copies it replaced:
 *
 * 1. every placeholder the built-in chain can emit is in the vocabulary;
 * 2. an angle run that is not in the vocabulary is literal text;
 * 3. a custom chain extends the vocabulary without mutating the default.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  DEFAULT_PLACEHOLDER_TYPES,
  PlaceholderLexicon,
} from '../../src/templating/PlaceholderLexicon.js';
import { ENHANCED_MASKING_INSTRUCTIONS } from '../../src/masking/EnhancedMasking.js';
import { DrainDataPlane } from '../../src/data/DrainDataPlane.js';
import { toAbstractTemplate } from '../../src/templating/TemplateCanonicalizer.js';
import { MaskingInstruction } from '@agentix-e/drain-ts';

describe('PlaceholderLexicon', () => {
  it('covers every mask name the default chain can emit', () => {
    for (const instruction of ENHANCED_MASKING_INSTRUCTIONS) {
      expect(
        DEFAULT_PLACEHOLDER_LEXICON.has(instruction.maskName),
        `chain emits <${instruction.maskName}> but the lexicon does not know it`,
      ).toBe(true);
    }
  });

  it('abstracts every name the chain emits through the public helper as well', () => {
    // The membership test above says the vocabulary *knows* the name; this one says the
    // public abstraction *uses* it. They are different claims: `<QUALIFIER>` was added to
    // the chain and to no vocabulary, and the pipeline's own `abstractTemplate` (built from
    // the configured chain) collapsed it to `<*>` while `toAbstractTemplate` — the helper a
    // consumer calls on a template string, and the one `templateIdentity` exports to
    // dashboards — left `<QUALIFIER>` in the label. Mac's template F1 read 67.17 through one
    // path and 64.76 through the other, which is how the divergence was found.
    for (const instruction of ENHANCED_MASKING_INSTRUCTIONS) {
      expect(
        toAbstractTemplate(`prefix <${instruction.maskName}> suffix`),
        `toAbstractTemplate does not abstract <${instruction.maskName}>`,
      ).toBe('prefix <*> suffix');
    }
    expect(toAbstractTemplate('ARPT: <NUM>: <QUALIFIER>::syncPowerState: WWEN[enabled]')).toBe(
      'ARPT: <*>: <*>::syncPowerState: WWEN[enabled]',
    );
  });

  it('derives the vocabulary from the chain that is actually configured', () => {
    const plane = new DrainDataPlane({
      maskingInstructions: [new MaskingInstruction(String.raw`ord_\d+`, 'ORDER_ID')],
    });
    expect(plane.placeholderLexicon.has('ORDER_ID')).toBe(true);
    expect(plane.placeholderLexicon.isPlaceholderToken('<ORDER_ID>')).toBe(true);
    // The built-in names stay available: `drain-ts` still emits `<*>` and a caller
    // may reuse a known type in its own chain.
    expect(plane.placeholderLexicon.has('NUM')).toBe(true);
  });

  it('reads an unknown angle run as literal text', () => {
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<init>')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<ok>')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<BODY>')).toBe(false);
  });

  it('reads the wildcard and every known type as a placeholder', () => {
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<*>')).toBe(true);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<NUM>')).toBe(true);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<BLOCK_ID>')).toBe(true);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<HEX>')).toBe(true);
  });

  it('does not treat a placeholder embedded in a token as a placeholder token', () => {
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('id[<HEX>]')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('node-<NUM>')).toBe(false);
  });

  it('rejects text that is not an angle run at all', () => {
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<>')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<NUM')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('NUM>')).toBe(false);
    expect(DEFAULT_PLACEHOLDER_LEXICON.isPlaceholderToken('<>')).toBe(false);
  });

  describe('abstractTemplate', () => {
    it('collapses known types, inline or standalone', () => {
      expect(
        DEFAULT_PLACEHOLDER_LEXICON.abstractTemplate(
          'PacketResponder <NUM> for block <BLOCK_ID> terminating',
        ),
      ).toBe('PacketResponder <*> for block <*> terminating');
      expect(DEFAULT_PLACEHOLDER_LEXICON.abstractTemplate('id[<HEX>] gsi_base[<NUM>]')).toBe(
        'id[<*>] gsi_base[<*>]',
      );
    });

    it('keeps literal angle runs exactly as written', () => {
      expect(DEFAULT_PLACEHOLDER_LEXICON.abstractTemplate('at java.lang.Thread.run(<init>)')).toBe(
        'at java.lang.Thread.run(<init>)',
      );
      expect(DEFAULT_PLACEHOLDER_LEXICON.abstractTemplate('node-160 0x1 <ok> ready')).toBe(
        'node-160 0x1 <ok> ready',
      );
    });

    it('leaves a comparison operator alone', () => {
      expect(DEFAULT_PLACEHOLDER_LEXICON.abstractTemplate('a < b > c')).toBe('a < b > c');
    });
  });

  describe('normalizeAnswer', () => {
    it('rewrites an unknown upper-case name to the wildcard', () => {
      expect(DEFAULT_PLACEHOLDER_LEXICON.normalizeAnswer('order <ORDER_ID> shipped')).toBe(
        'order <*> shipped',
      );
    });

    it('leaves known types and lower-case literals untouched', () => {
      expect(DEFAULT_PLACEHOLDER_LEXICON.normalizeAnswer('from <IP> at <init>')).toBe(
        'from <IP> at <init>',
      );
    });
  });

  describe('extension', () => {
    it('adds names without mutating the receiver', () => {
      const extended = DEFAULT_PLACEHOLDER_LEXICON.withNames(['ORDER_ID']);
      expect(extended.has('ORDER_ID')).toBe(true);
      expect(DEFAULT_PLACEHOLDER_LEXICON.has('ORDER_ID')).toBe(false);
      expect(extended.isPlaceholderToken('<ORDER_ID>')).toBe(true);
    });

    it('keeps a known pattern when the name is re-declared', () => {
      const extended = DEFAULT_PLACEHOLDER_LEXICON.withNames(['IP']);
      expect(extended.patternFor('IP')).toBe(DEFAULT_PLACEHOLDER_LEXICON.patternFor('IP'));
    });

    it('gives an unknown name a permissive pattern', () => {
      const extended = DEFAULT_PLACEHOLDER_LEXICON.with([
        { name: 'TICKET', pattern: '[A-Z]+-\\d+' },
      ]);
      expect(extended.patternFor('TICKET')).toBe('[A-Z]+-\\d+');
      expect(extended.patternFor('UNKNOWN_TYPE')).toBe(String.raw`\S+`);
    });

    it('always contains the wildcard, even when constructed without it', () => {
      const lexicon = new PlaceholderLexicon([{ name: 'ONLY', pattern: 'x' }]);
      expect(lexicon.has('*')).toBe(true);
      expect(lexicon.isPlaceholderToken('<*>')).toBe(true);
      expect(lexicon.isPlaceholderToken('<NUM>')).toBe(false);
    });
  });

  it('exposes its names in registration order', () => {
    const names = DEFAULT_PLACEHOLDER_LEXICON.names;
    expect(names[0]).toBe(DEFAULT_PLACEHOLDER_TYPES[0]!.name);
    expect(names).toContain('*');
  });
});

describe('PlaceholderLexicon — patterns keep the mask they describe', () => {
  const matches = (name: string, span: string): boolean =>
    new RegExp(`^(?:${DEFAULT_PLACEHOLDER_LEXICON.patternFor(name)})$`).test(span);

  it('accepts every span the masking chain would have produced', () => {
    expect(matches('IP', '10.251.31.132')).toBe(true);
    expect(matches('BLOCK_ID', 'blk_-6952295868487656571')).toBe(true);
    expect(matches('UUID', 'b9000564-fe1a-409b-b8cc-1e88b294cd1d')).toBe(true);
    expect(matches('NUM', '3.14')).toBe(true);
    expect(matches('NUM', '-42')).toBe(true);
    expect(matches('HEX', '0xfec00000')).toBe(true);
    expect(matches('HEX', 'deadbeef')).toBe(true);
    expect(matches('HEX', '1a2b')).toBe(true);
    expect(matches('PATH', '/var/log/app.log')).toBe(true);
    expect(matches('PATH', '/10.251.31.132:50010')).toBe(true);
    expect(matches('HOSTNAME', 'db-primary.local')).toBe(true);
  });

  it('rejects a span the mask would not have produced', () => {
    expect(matches('NUM', 'abc')).toBe(false);
    expect(matches('HEX', '1234')).toBe(false);
    expect(matches('IP', 'not-an-ip')).toBe(false);
    expect(matches('HOSTNAME', 'nodots')).toBe(false);
    expect(matches('PATH', 'relative/path')).toBe(false);
  });
});
