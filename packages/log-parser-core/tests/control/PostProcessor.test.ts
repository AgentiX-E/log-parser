import { describe, it, expect } from 'vitest';
import { PostProcessor } from '../../src/control/PostProcessor.js';

describe('PostProcessor', () => {
  describe('typeIps', () => {
    it('should replace IP with <IP>', () => {
      expect(PostProcessor.typeIps('from 192.168.1.1 to')).toBe('from <IP> to');
    });

    it('should replace another IP', () => {
      expect(PostProcessor.typeIps('host 10.0.0.1 ready')).toBe('host <IP> ready');
    });

    it('should not replace partial IP', () => {
      expect(PostProcessor.typeIps('version 1.2.3')).toBe('version 1.2.3');
    });
  });

  describe('typePaths', () => {
    it('should replace paths with <PATH>', () => {
      expect(PostProcessor.typePaths('open /var/log/syslog file')).toBe('open <PATH> file');
    });

    it('should handle Windows paths', () => {
      const result = PostProcessor.typePaths('file C:\\Windows\\System32 not found');
      expect(result).toContain('<PATH>');
    });

    it('should not replace single slash', () => {
      expect(PostProcessor.typePaths('a / b')).toBe('a / b');
    });
  });

  describe('typeUuids', () => {
    it('should replace UUID with <UUID>', () => {
      expect(PostProcessor.typeUuids('id 550e8400-e29b-41d4-a716-446655440000 here')).toBe(
        'id <UUID> here',
      );
    });

    it('should handle uppercase', () => {
      expect(PostProcessor.typeUuids('id 550E8400-E29B-41D4-A716-446655440000')).toBe('id <UUID>');
    });

    it('should not replace invalid UUID', () => {
      expect(PostProcessor.typeUuids('not 12345-uuid')).toBe('not 12345-uuid');
    });
  });

  describe('typeEmails', () => {
    it('should replace email with <EMAIL>', () => {
      expect(PostProcessor.typeEmails('contact user@example.com now')).toBe('contact <EMAIL> now');
    });

    it('should handle complex emails', () => {
      expect(PostProcessor.typeEmails('from user.name@sub.example.com')).toBe('from <EMAIL>');
    });

    it('should not replace non-email', () => {
      expect(PostProcessor.typeEmails('User alice')).toBe('User alice');
    });
  });

  describe('typeHostnames', () => {
    it('should replace hostname with <HOSTNAME>', () => {
      expect(PostProcessor.typeHostnames('connect to db.primary.local')).toBe(
        'connect to <HOSTNAME>',
      );
    });

    it('should handle multi-segment hostnames', () => {
      expect(PostProcessor.typeHostnames('host api.prod.example.com')).toBe('host <HOSTNAME>');
    });

    it('should not replace IP-prefixed tokens', () => {
      expect(PostProcessor.typeHostnames('at 192.168.1.1.com')).toBe('at 192.168.1.1.com');
    });
  });

  describe('verifyConsistency', () => {
    it('should verify all logs match', () => {
      expect(
        PostProcessor.verifyConsistency('User <*> logged in', [
          'User alice logged in',
          'User bob logged in',
        ]),
      ).toBe(true);
    });

    it('should detect mismatch', () => {
      expect(
        PostProcessor.verifyConsistency('User <*> logged in', [
          'User alice logged in',
          'ERROR connection failed',
        ]),
      ).toBe(false);
    });

    it('should handle typed variables', () => {
      expect(
        PostProcessor.verifyConsistency('from <IP> at <NUM>', [
          'from 192.168.1.1 at 42',
          'from 10.0.0.1 at 8080',
        ]),
      ).toBe(true);
    });

    it('should handle empty log list', () => {
      expect(PostProcessor.verifyConsistency('any template', [])).toBe(true);
    });
  });

  describe('correct (9-rule engine)', () => {
    it('should replace IP addresses with <IP>', () => {
      const result = PostProcessor.correct('User <*> from 192.168.1.1 port <*>', [
        'User alice from 192.168.1.1 port 22',
      ]);
      expect(result.template).toContain('<IP>');
      expect(result.rulesApplied).toContain('type-ips');
    });

    it('should replace UUIDs with <UUID>', () => {
      const result = PostProcessor.correct('User <*> id 550e8400-e29b-41d4-a716-446655440000', [
        'User alice id 550e8400-e29b-41d4-a716-446655440000',
      ]);
      expect(result.template).toContain('<UUID>');
      expect(result.rulesApplied).toContain('type-uuids');
    });

    it('should replace emails with <EMAIL>', () => {
      const result = PostProcessor.correct('User <*> email user@example.com', [
        'User alice email user@example.com',
      ]);
      expect(result.template).toContain('<EMAIL>');
      expect(result.rulesApplied).toContain('type-emails');
    });

    it('should replace hostnames with <HOSTNAME>', () => {
      const result = PostProcessor.correct('connect to db.primary.local', [
        'connect to db.primary.local',
      ]);
      expect(result.template).toContain('<HOSTNAME>');
    });

    it('should replace paths with <PATH>', () => {
      const result = PostProcessor.correct('open /var/log/syslog file', [
        'open /var/log/syslog file',
      ]);
      expect(result.template).toContain('<PATH>');
    });

    it('should replace booleans (BL rule)', () => {
      const result = PostProcessor.correct('flag true enabled', ['flag true enabled']);
      expect(result.template).toContain('<*>');
      expect(result.rulesApplied).toContain('BL/US');
    });

    it('should replace null/root (US rule)', () => {
      const result = PostProcessor.correct('user root action', ['user root action']);
      expect(result.template).toContain('<*>');
      expect(result.rulesApplied).toContain('BL/US');
    });

    it('should consolidate consecutive variables (CV rule)', () => {
      const result = PostProcessor.correct('A <*> <*> B', ['A 1 2 B']);
      expect(result.template).toBe('A <*> B');
      expect(result.rulesApplied).toContain('CV');
    });

    /**
     * A digit-leading FQDN survives the typed hostname rule (which refuses names
     * starting with a digit) and is caught by the path/FQDN rule instead. This is
     * the only input that reaches PS, so it is also the only one that proves the
     * rule still exists.
     */
    it('should normalise a digit-leading FQDN (PS rule)', () => {
      const result = PostProcessor.correct('resolve 1.2.3.example ok', [
        'resolve 1.2.3.example ok',
      ]);
      expect(result.template).toBe('resolve <*> ok');
      expect(result.rulesApplied).toContain('PS');
    });

    it('should collapse delimiter-separated variables through WV and CV', () => {
      // LogBatcher's DV rule is gone (unreachable once WV consumes `delim<*>`);
      // the observable behaviour it was written for must not change.
      const dotted = PostProcessor.correct('host <*>.<*> port', ['host 10.0.0.1 port']);
      expect(dotted.template).toBe('host <*> port');

      const dashed = PostProcessor.correct('bind <*>-<*> port', ['bind 8080-8081 port']);
      expect(dashed.template).toBe('bind <*> port');
    });

    /**
     * The WV rule exists for `abc<*>` (a word glued to a variable). Its character
     * class must not treat the `*>` of a preceding placeholder as a word: doing so
     * rewrote `<*><*>` into the invalid `<` + `<*>`, a template that matches
     * nothing, and two adjacent variables are a legitimate model answer.
     */
    it('should not treat a preceding placeholder as a word (WV boundary)', () => {
      const adjacent = PostProcessor.correct('read <*><*> done', ['read 1 2 done']);
      expect(adjacent.template).toBe('read <*> done');

      const glued = PostProcessor.correct('read abc<*> done', ['read abc123 done']);
      expect(glued.template).toBe('read <*> done');
      expect(glued.rulesApplied).toContain('WV');
    });

    it('leaves a variable whose glue is punctuation alone', () => {
      // `<*>!` is a value followed by an exclamation mark, not a word glued to a
      // value; only a word (or a second variable) makes the token one value.
      expect(PostProcessor.correct('alert <*>!', ['alert 42!']).template).toBe('alert <*>!');
    });

    it('stays linear on a token that carries no variable', () => {
      // The regex this replaced scanned to the end of the token from every start
      // position (`js/polynomial-redos`); 200k characters took seconds. The walk
      // asks once per token, so the same input is instant and unchanged.
      const long = 'w'.repeat(200_000);
      expect(PostProcessor.correct(`prefix ${long}`, []).template).toBe(`prefix ${long}`);
    });

    it('should report no rules when template is already clean', () => {
      const result = PostProcessor.correct('User <*> logged in from <IP>', [
        'User alice logged in from 192.168.1.1',
      ]);
      // May apply CS-warning if consistency check triggers, but no other rules
      const nonCsRules = result.rulesApplied.filter((r) => r !== 'CS-warning');
      expect(nonCsRules.length).toBe(0);
    });

    it('should detect consistency failure (CS rule)', () => {
      const result = PostProcessor.correct('User <*> logged in', [
        'User alice logged in',
        'ERROR something broke',
      ]);
      expect(result.rulesApplied).toContain('CS-warning');
    });

    it('should handle mixed typed and heuristic corrections', () => {
      const result = PostProcessor.correct('from 192.168.1.1 port 8080 user true path /var/log', [
        'from 192.168.1.1 port 8080 user true path /var/log',
      ]);
      expect(result.template).toContain('<IP>');
      expect(result.template).toContain('<PATH>');
      expect(result.template).toContain('<*>');
      expect(result.rulesApplied.length).toBeGreaterThan(1);
    });
  });

  // ── correct() integration (I4 continued) ──

  it('correct handles CS rule with mismatched logs', () => {
    const result = PostProcessor.correct('User <*> logged', ['completely different']);
    // CS warns when template does not match all logs
    expect(result.rulesApplied).toContain('CS-warning');
  });

  it('correct normalizes whitespace consistently', () => {
    const r = PostProcessor.correct('  a   b  c  ', []);
    expect(r.template).toBe('a b c');
  });

  it('correct type-classifies long paths', () => {
    const result = PostProcessor.correct('File at /a/b/c/d/e/f', []);
    // Long path gets replaced with <*> by PS rule
    expect(result.template).toContain('<PATH>');
  });

  it('correct consolidates digit-rich tokens via DG', () => {
    const result = PostProcessor.correct('port 8080 processed', []);
    expect(result.rulesApplied).toContain('DG');
  });

  it('correct applies BL rule for boolean values', () => {
    const result = PostProcessor.correct('true false result', []);
    expect(result.rulesApplied).toContain('BL/US');
  });

  it('correct applies US rule for null/root', () => {
    const result = PostProcessor.correct('user null root admin', []);
    expect(result.rulesApplied).toContain('BL/US');
    expect(result.template).toContain('<*>');
  });

  it('correct consolidates consecutive variables via CV', () => {
    const result = PostProcessor.correct('<*> <*> a', []);
    expect(result.rulesApplied).toContain('CV');
  });

  /**
   * An odd run of glued placeholders needs more than one pass: a global replace
   * consumes non-overlapping pairs, so `<*><*><*>` becomes `<*><*>` and only a
   * second pass reaches `<*>`. Models emit exactly this when they split one
   * variable twice, which is why the loop exists rather than a single replace.
   */
  it('collapses a glued run of three placeholders to one', () => {
    const result = PostProcessor.correct('read <*><*><*> done', ['read 1 2 3 done']);
    expect(result.template).toBe('read <*> done');
    expect(result.rulesApplied).toContain('CV');
  });

  it('correct handles path with trailing slash', () => {
    const result = PostProcessor.correct('dir /usr/bin/', []);
    expect(result.template).toContain('<PATH>');
  });

  it('correct handles digit-dominant token 123abc', () => {
    const result = PostProcessor.correct('code 123abc result', []);
    expect(result.template).toContain('<*>');
  });

  it('correct preserves alpha-prefixed tokens', () => {
    const result = PostProcessor.correct('value abc123 kept', []);
    expect(result.template).not.toContain('<*>');
  });

  it('typePaths handles backslash Windows paths', () => {
    const result = PostProcessor.typePaths('File at C:/Windows/System32/log.txt');
    expect(result).toContain('<PATH>');
  });

  it('typeHostnames excludes @-containing tokens', () => {
    const result = PostProcessor.typeHostnames('user@example.com from api.example.com');
    expect(result).toContain('<HOSTNAME>');
  });
});

describe('PostProcessor — templates that need no correction', () => {
  it('leaves a clean literal template untouched', () => {
    const result = PostProcessor.correct('alpha beta gamma', ['alpha beta gamma']);

    expect(result.template).toBe('alpha beta gamma');
    expect(result.rulesApplied).toEqual([]);
  });

  it('keeps a short path-like fragment instead of masking it', () => {
    const result = PostProcessor.correct('a / b', ['a / b']);
    expect(result.template).toContain('/');
  });
});

describe('PostProcessor — compilation must not invent or hide structure', () => {
  it('matches a placeholder that sits inside a token', () => {
    // The masking chain writes `id[<HEX>]`; a whole-token matcher escaped the
    // brackets and could never match a real line.
    const matches = PostProcessor.compile('IOAPIC (id[<HEX>] gsi_base[<NUM>])');
    expect(matches('IOAPIC (id[0x08] gsi_base[0])')).toBe(true);
    expect(matches('IOAPIC (id[0x09] gsi_base[3])')).toBe(true);
    expect(matches('IOAPIC (id[0x09] gsi_base[0]) extra')).toBe(false);
  });

  it('matches a chain-specific placeholder', () => {
    const matches = PostProcessor.compile('block <BLOCK_ID> size <NUM>');
    expect(matches('block blk_38865049064139660 size 248')).toBe(true);
    expect(matches('block blk_-6952295868487656571 size 12')).toBe(true);
  });

  it('tolerates indentation and repeated spaces', () => {
    const matches = PostProcessor.compile('user <*> logged in');
    expect(matches('   user alice logged in')).toBe(true);
    expect(matches('user   alice   logged in ')).toBe(true);
  });

  it('requires a typed placeholder to satisfy its type', () => {
    const matches = PostProcessor.compile('from <IP> port <NUM>');
    expect(matches('from 10.0.0.1 port 8080')).toBe(true);
    expect(matches('from not-an-address port 8080')).toBe(false);
  });

  it('reads an unknown angle run as literal text', () => {
    const matches = PostProcessor.compile('frame <init> done');
    expect(matches('frame <init> done')).toBe(true);
    expect(matches('frame anything done')).toBe(false);
  });

  it('reports a warning when the answer does not cover its own samples', () => {
    const result = PostProcessor.correct('disk read <*> bytes', ['disk read 4 bytes from sda']);
    expect(result.rulesApplied).toContain('CS-warning');
  });
});

describe('PostProcessor — vocabulary and language are configurable', () => {
  it('normalises an invented placeholder name to the wildcard', () => {
    const result = PostProcessor.correct('order <TICKET_KEY> shipped', ['order 42 shipped']);
    expect(result.template).toBe('order <*> shipped');
    expect(result.rulesApplied).toContain('PH');
  });

  it('leaves a known type untouched', () => {
    const result = PostProcessor.correct('from <IP> done', ['from 10.0.0.1 done']);
    expect(result.rulesApplied).not.toContain('PH');
  });

  it('keeps every literal when the variable list is empty', () => {
    // `true` is a variable in a log line and a constant in a config dump. Mining the
    // dump with the log list would erase the value that distinguishes two events.
    const withDefaults = PostProcessor.correct('feature enabled = true', [
      'feature enabled = true',
    ]);
    const withoutDefaults = PostProcessor.correct(
      'feature enabled = true',
      ['feature enabled = true'],
      {
        variableStrings: [],
      },
    );

    expect(withDefaults.template).toBe('feature enabled = <*>');
    expect(withoutDefaults.template).toBe('feature enabled = true');
  });
});
