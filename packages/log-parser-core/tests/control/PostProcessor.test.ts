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

    /**
     * Booleans are text in most of these corpora, so the rule leaves them.
     *
     * `false` is kept by the annotation 47 times and replaced once; `unknown` is kept
     * 263 times and never replaced. The list is one word long — `root`, replaced 418
     * times and kept none — because that is the only word the sixteen corpora agree
     * on. A caller with a different convention passes `variableStrings`.
     */
    it('leaves a boolean alone and replaces a user name', () => {
      const flag = PostProcessor.correct('flag true enabled', ['flag true enabled']);
      expect(flag.template).toBe('flag true enabled');
      expect(flag.rulesApplied).not.toContain('BL/US');

      const user = PostProcessor.correct('user root action', ['user root action']);
      expect(user.template).toBe('user <*> action');
      expect(user.rulesApplied).toContain('BL/US');
    });

    it('should replace a user name (US rule)', () => {
      const result = PostProcessor.correct('session opened for user root by', [
        'session opened for user root by',
      ]);
      expect(result.template).toBe('session opened for user <*> by');
      expect(result.rulesApplied).toContain('BL/US');
    });

    it('should consolidate two variables written as one token (CV rule)', () => {
      const result = PostProcessor.correct('A <*><*> B', ['A 12 B']);
      expect(result.template).toBe('A <*> B');
      expect(result.rulesApplied).toContain('CV');
    });

    /**
     * A space between two wildcards is a token boundary, and two tokens are two
     * values. HDFS writes `BLOCK* NameSystem.allocateBlock: <*> <*>` and Spark writes
     * `MemoryStore started with capacity <*> GB`; merging either changed the token
     * count, the adoption gate refused the answer for it, and the engine's own
     * template stayed in place.
     */
    it('keeps wildcards that a space separates, and a unit beside one', () => {
      const spaced = PostProcessor.correct('allocateBlock: <*> <*>', ['allocateBlock: a b']);
      expect(spaced.template).toBe('allocateBlock: <*> <*>');

      const unit = PostProcessor.correct('capacity <*> GB', ['capacity 1 GB']);
      expect(unit.template).toBe('capacity <*> GB');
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

    /**
     * A key is not a word glued to its value.
     *
     * `uid=<*>` is how 7,045 gold token positions across the sixteen corpora are
     * written: the key is literal text, the value is the wildcard, and the `=` is
     * the separator between them. The word-glue rule read `uid=` as a word and
     * erased both halves, so every keyed field a model returned arrived at the
     * adoption gate as a bare `<*>`.
     */
    it('keeps a keyed field whose value is a variable', () => {
      const equal = PostProcessor.correct('uid=<*> gid=<*>', ['uid=0 gid=0', 'uid=1 gid=1']);
      expect(equal.template).toBe('uid=<*> gid=<*>');

      const colon = PostProcessor.correct('host:<*> port:<*>', ['host:a port:1', 'host:b port:2']);
      expect(colon.template).toBe('host:<*> port:<*>');
    });

    /**
     * Two variables joined by punctuation are two values.
     *
     * `a:b` is the shape of 4,409 gold tokens, `a::b` of 1,015 more and `a_b` of 609:
     * the annotation writes both wildcards, so collapsing the token to one wildcard
     * is not a repair of a noisy answer — it is a rewriting of a correct one. It was
     * measured as the single largest source of loss on the perfect-model path:
     * Proxifier's `<*>:<*> open through proxy <*>:<*> HTTPS` arrived at the gate as
     * `<*> open through proxy <*> HTTPS`, and the corpus reads 12.5% instead of 77.8%.
     */
    it('keeps two variables separated by punctuation', () => {
      const samples = ['a:1 open through proxy a:1 HTTPS', 'b:2 open through proxy b:2 HTTPS'];
      const result = PostProcessor.correct('<*>:<*> open through proxy <*>:<*> HTTPS', samples);
      expect(result.template).toBe('<*>:<*> open through proxy <*>:<*> HTTPS');
      expect(result.rulesApplied).not.toContain('WV');
    });

    /**
     * A last label with a capital in it is an identifier, not a top-level domain.
     *
     * The hostname rule matched `/^[a-z]+$/i`, so `NameSystem.addStoredBlock` — a
     * class and a method in HDFS, written the same way by all 994 of its lines —
     * became `<HOSTNAME>`. No TLD carries a capital letter, and requiring the last
     * label to be lower case is the whole of the distinction.
     */
    it('leaves a dotted identifier alone', () => {
      const samples = [
        'BLOCK* NameSystem.addStoredBlock: blockMap updated: 10.251.73.220:50010 is added to blk_1 size 1',
        'BLOCK* NameSystem.addStoredBlock: blockMap updated: 10.251.43.115:50010 is added to blk_2 size 1',
      ];
      const result = PostProcessor.correct(
        'BLOCK* NameSystem.addStoredBlock: blockMap updated: <*>:<*> is added to <*> size <*>',
        samples,
      );
      expect(result.template).toBe(
        'BLOCK* NameSystem.addStoredBlock: blockMap updated: <*>:<*> is added to <*> size <*>',
      );
    });

    /**
     * A package prefix is not a host, even when a package segment is spelled like a
     * top-level domain.
     *
     * `java.net.NoRouteToHostException` and `java.io.IOException` are the two shapes
     * that survived the `name.tld` test: `net` and `io` are real TLDs, so the prefix
     * `java.net` — a name ending in a lower-case label — read as a host and the answer
     * lost its class name (15 gold positions across Hadoop and Zookeeper). A dotted
     * name that continues with a capitalised segment is an identifier chain, and the
     * capital is the evidence: no host is written that way.
     */
    it('leaves a package prefix alone when a class name continues it', () => {
      const ex =
        'Task: <*> - exited : java.net.NoRouteToHostException: No Route to Host from MININT-<*>/<*> to <*>:<*> failed';
      const samples = [
        'Task: 1 - exited : java.net.NoRouteToHostException: No Route to Host from MININT-1/10.0.0.1 to 10.0.0.2:50010 failed',
        'Task: 2 - exited : java.net.NoRouteToHostException: No Route to Host from MININT-2/10.0.0.3 to 10.0.0.4:50010 failed',
      ];
      const result = PostProcessor.correct(ex, samples);
      expect(result.template).toBe(ex);
      expect(result.template).not.toContain('<HOSTNAME>.NoRouteToHostException');
    });

    it('leaves a dotted name alone when its last label is not a suffix', () => {
      // The closed TLD list is the other half of the rule: `org.apache.hadoop...`
      // ends in a package segment, and `foo.zz` is not a host either.
      const samples = ['mode foo.zz selected', 'mode foo.zz reselected'];
      const result = PostProcessor.correct('mode foo.zz selected', samples);
      expect(result.template).toBe('mode foo.zz selected');
      expect(result.template).not.toContain('<HOSTNAME>');
    });

    it('still types a host that ends the token', () => {
      const samples = [
        'connecting to proxy.cse.cuhk.edu.hk now',
        'connecting to proxy.cse.cuhk.edu.hk again',
      ];
      const result = PostProcessor.correct('connecting to proxy.cse.cuhk.edu.hk now', samples);
      expect(result.template).toBe('connecting to <HOSTNAME> now');
    });

    it('should collapse a word glued to a variable through WV', () => {
      // The rule the WV stage exists for, kept: a word and a value written without a
      // separator are one value under two spellings.
      const glued = PostProcessor.correct('read abc<*> done', ['read abc123 done']);
      expect(glued.template).toBe('read <*> done');
      expect(glued.rulesApplied).toContain('WV');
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

  it('correct applies BL/US rule to a user name', () => {
    const result = PostProcessor.correct('session for root closed', []);
    expect(result.rulesApplied).toContain('BL/US');
  });

  it('correct applies US rule for null/root', () => {
    const result = PostProcessor.correct('user null root admin', []);
    expect(result.rulesApplied).toContain('BL/US');
    expect(result.template).toContain('<*>');
  });

  it('correct consolidates a glued pair of variables via CV', () => {
    const result = PostProcessor.correct('<*><*> a', []);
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
    // `root` is a user name in a log line and a directory in a configuration dump.
    // Mining the dump with the log list would erase the value that distinguishes two
    // events, so the list is an option and an empty list is a supported answer.
    const line = 'session opened for user root by';
    const withDefaults = PostProcessor.correct(line, [line]);
    const withoutDefaults = PostProcessor.correct(line, [line], { variableStrings: [] });

    expect(withDefaults.template).toBe('session opened for user <*> by');
    expect(withoutDefaults.template).toBe(line);
  });
});

describe('PostProcessor — a repair may not rewrite the shape the annotation keeps', () => {
  /**
   * A URL is one token. Typing its host and path splits it into
   * `<HOSTNAME><PATH>`, which is a segmentation the template grammar does not have
   * and the annotation never writes: across the sixteen corpora, of the 117 URL
   * tokens the annotation leaves literal (6) or masks as one value (111), none is
   * split. The three gold annotations this rule rewrote (`wiki.apache.org` twice,
   * `www.google.com` once) are constant documentation URLs.
   */
  it('does not split a literal URL into host and path', () => {
    const line = 'see http://wiki.apache.org/hadoop/NoRouteToHost for details';
    const result = PostProcessor.correct(
      'see http://wiki.apache.org/hadoop/NoRouteToHost for details',
      [line],
    );
    expect(result.template).toBe(line);
    expect(result.template).not.toContain('<HOSTNAME>');
    expect(result.template).not.toContain('<PATH>');
  });

  it('does not split a URL whose query carries placeholders', () => {
    const template =
      'after trim url = https://www.google.com/_/chrome/newtab?rlz=<*>&espv=<*>&ie=UTF-<*>';
    const result = PostProcessor.correct(template, [
      'after trim url = https://www.google.com/_/chrome/newtab?rlz=1&espv=2&ie=UTF-8',
    ]);
    expect(result.template).toBe(template);
  });

  /**
   * Digit exclusion is for a bare numeric token. Every one of the seventeen gold
   * tokens DG fires on starts with an opening bracket — `(0/0),` ten times and
   * `(v001` seven times — because the bracket is structure the event carries and
   * the digits inside it are not an unattached value.
   */
  it('leaves a bracketed token alone even when it is digit-dominant', () => {
    const template =
      '<*>: to=<*>, ctladdr=<*> (0/0), delay=<*>:<*>:<*>, xdelay=<*>:<*>:<*>, mailer=relay';
    const result = PostProcessor.correct(template, [
      '<*> : to=<*>, ctladdr=<*> (0/0), delay=<*>:<*>:<*>, xdelay=<*>:<*>:<*>, mailer=relay',
    ]);
    expect(result.template).toBe(template);
  });

  it('leaves a word-prefixed bracketed token alone', () => {
    const template = '<*> (v001 DELL PE BKC <*> MSFT <*>) @ <*>';
    const result = PostProcessor.correct(template, [template]);
    expect(result.template).toBe(template);
  });

  it('folds a placeholder wrapped in escaped punctuation into the bare wildcard', () => {
    // HPC writes a component name as `\042alt0\042` (octal-escaped quotes) and the
    // annotation keeps one wildcard for the whole component. A model that answers
    // `\042<*>\042` carries the representation noise around the value; leaving it
    // turns a correct template into a literal that matches nothing in the oracle
    // (and costs HPC 12 lines, which the template-level PA/FTA amplify).
    const template =
      'Component State Change: Component \\042<*>\\042 is in the unavailable state (HWID=<*>)';
    const samples = [
      'Component State Change: Component \\042alt0\\042 is in the unavailable state (HWID=3180)',
      'Component State Change: Component \\042SCSI-WWID:0100\\042 is in the unavailable state (HWID=1973)',
    ];
    const result = PostProcessor.correct(template, samples);
    expect(result.template).toBe(
      'Component State Change: Component <*> is in the unavailable state (HWID=<*>)',
    );
  });

  it('still excludes a bare digit-dominant token', () => {
    expect(PostProcessor.correct('port 8080 processed', []).template).toBe('port <*> processed');
    expect(PostProcessor.correct('code 123abc result', []).template).toBe('code <*> result');
  });

  it('keeps the closing punctuation a digit token carries', () => {
    // HPC writes `boot  (command 1911)` and the annotation keeps the closing
    // parenthesis around the value: `boot (command <*>)`. Replacing the whole token
    // with `<*>` deleted the frame and cost 67 boot lines plus 66 wait lines.
    expect(PostProcessor.correct('boot (command 1911)', ['boot  (command 1911)']).template).toBe(
      'boot (command <*>)',
    );
    expect(PostProcessor.correct('wait (command 1975)', ['wait  (command 1975)']).template).toBe(
      'wait (command <*>)',
    );
    expect(PostProcessor.correct('value 1234, next', []).template).toBe('value <*>, next');
    expect(PostProcessor.correct('result 1234).', []).template).toBe('result <*>).');
  });

  it('keeps a digit-leading token whose digits are a minority or mixed-case', () => {
    expect(PostProcessor.correct('token 1abcdefghij kept', []).template).toBe(
      'token 1abcdefghij kept',
    );
    expect(PostProcessor.correct('id 1A2345 kept', []).template).toBe('id 1A2345 kept');
  });

  /**
   * A run of placeholders with nothing else in the token is one value split into
   * several; a run glued to punctuation is keyed syntax where the annotation keeps
   * every position. Across the sixteen corpora, all fifteen gold tokens containing
   * `<*><*>` are mixed (`ComponentInfo{<*><*>.<*>}` and `<*>:<*><*>` on Android).
   */
  it('keeps adjacent placeholders inside a token that carries syntax', () => {
    const template = 'getRecentTasks: topActivity=ComponentInfo{<*><*>.<*>}';
    const result = PostProcessor.correct(template, [
      'getRecentTasks: topActivity=ComponentInfo{1 2.com}',
    ]);
    expect(result.template).toBe(template);
  });

  it('keeps a colon-keyed pair of adjacent placeholders', () => {
    const template = 'Killing <*>:<*><*> (adj <*>): empty for <*>';
    const result = PostProcessor.correct(template, ['Killing 1:2 (adj 3): empty for 4']);
    expect(result.template).toBe(template);
  });

  it('still collapses a token that holds nothing but placeholders', () => {
    expect(PostProcessor.correct('read <*><*><*> done', []).template).toBe('read <*> done');
  });

  /**
   * A separator glued to the end of a placeholder belongs to that placeholder's
   * value: Windows writes `Core: <*>\cbscore.dll` where the path prefix is the
   * masked value and the file name is the literal. Reading the backslash as the
   * start of a path turned the literal into `<*><PATH>`.
   */
  it('does not start a path immediately after a placeholder', () => {
    const template = 'Loaded Servicing Stack <*> with Core: <*>\\cbscore.dll';
    const result = PostProcessor.correct(template, [
      'Loaded Servicing Stack 10.0 with Core: C:\\Windows\\WinSxS\\cbscore.dll',
    ]);
    expect(result.template).toBe(template);
  });

  it('still types a path that follows whitespace', () => {
    expect(PostProcessor.typePaths('open /var/log/syslog file')).toBe('open <PATH> file');
  });

  /**
   * An email written inside a parenthesised attribution is part of that
   * description, not a value the event varies: the only raw-line email the sixteen
   * corpora keep literal is `(bhcompile@bugs.build.redhat.com)`.
   */
  it('leaves a parenthesised email literal', () => {
    const template = 'Linux version <*> (bhcompile@bugs.build.redhat.com) (gcc version <*>)';
    const result = PostProcessor.correct(template, [
      'Linux version 2.6.9 (bhcompile@bugs.build.redhat.com) (gcc version 3.3.3)',
    ]);
    expect(result.template).toBe(template);
  });

  it('still types an email that stands as its own token', () => {
    expect(PostProcessor.typeEmails('mail bob@example.com now')).toBe('mail <EMAIL> now');
  });
});
