/**
 * Template registry behaviour.
 *
 * The registry is the single authority for learned templates, so its tests cover
 * the three tiers, the refine-or-insert decision, and the invariants that keep
 * aggregation identities stable (one template per cluster, no stale index
 * entries after replacement).
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_PLACEHOLDER_LEXICON } from '../../src/templating/PlaceholderLexicon.js';
import { TemplateRegistry } from '../../src/cache/TemplateRegistry.js';

describe('TemplateRegistry', () => {
  it('registers a template and exposes it by cluster id', () => {
    const registry = new TemplateRegistry();
    const entry = registry.register({ clusterId: 1, typedTemplate: 'User <*> from <IP>' });

    expect(entry.abstractTemplate).toBe('User <*> from <*>');
    expect(entry.tokenCount).toBe(4);
    expect(registry.size).toBe(1);
    expect(registry.getByClusterId(1)).toBe(entry);
  });

  it('normalizes whitespace on registration', () => {
    const registry = new TemplateRegistry();
    const entry = registry.register({ clusterId: 1, typedTemplate: '  a   <*>   b ' });
    expect(entry.typedTemplate).toBe('a <*> b');
    expect(entry.abstractTemplate).toBe('a <*> b');
  });

  it('matches strictly when both structure and type hold', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'from <IP> port <NUM>' });

    const match = registry.matchStrict('from 10.0.0.1 port 8080');
    expect(match?.clusterId).toBe(1);
    expect(match?.hits).toBe(1);
  });

  it('does not match strictly when the type is violated', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'from <IP> port <NUM>' });
    expect(registry.matchStrict('from somewhere port abc')).toBeNull();
  });

  it('matches loosely exactly when the type is the only difference', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'from <IP> port <NUM>' });

    const loose = registry.matchLoose('from somewhere port abc');
    expect(loose?.clusterId).toBe(1);
    // A strict match must not be reported as loose, or the loose counter lies.
    expect(registry.matchLoose('from 10.0.0.1 port 80')).toBeNull();
  });

  it('returns null for a different token count', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'a <*> b' });
    expect(registry.matchLoose('a b c d')).toBeNull();
    expect(registry.matchStrict('a b')).toBeNull();
  });

  it('finds a template whose first token carries a placeholder', () => {
    // The masking chain writes inside tokens, so a template can start with
    // `release:lock=<NUM>`. Filing it under that literal files it under a key no line
    // ever asks for: a line's first token there is the value, not the template.
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'release:lock=<NUM>, flg=<HEX>, uid=<NUM>' });

    expect(registry.matchStrict('release:lock=189667585, flg=0x0, uid=1000')?.clusterId).toBe(1);
    expect(registry.matchLoose('release:lock=abc, flg=0x0, uid=1000')?.clusterId).toBe(1);
  });

  it('rejects a template whose first literal differs', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'alpha <*> omega' });
    expect(registry.matchStrict('beta x omega')).toBeNull();
  });

  it('finds templates that start with a placeholder through the wildcard bucket', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 7, typedTemplate: '<*> connected to <HOSTNAME>' });
    // The template starts with a placeholder, so it lives in the `*` bucket for
    // its token count and must still be found.
    expect(registry.matchStrict('client connected to db.internal')?.clusterId).toBe(7);
    // HOSTNAME requires a dot; the loose tier still finds it.
    expect(registry.matchLoose('client connected to dbinternal')?.clusterId).toBe(7);
  });

  it('replaces the entry for an existing cluster instead of duplicating it', () => {
    const registry = new TemplateRegistry();
    const first = registry.register({ clusterId: 3, typedTemplate: 'old <*>' });
    const second = registry.register({ clusterId: 3, typedTemplate: 'new <*>', id: first.id });

    expect(registry.size).toBe(1);
    expect(second.id).toBe(first.id);
    expect(registry.getByClusterId(3)?.typedTemplate).toBe('new <*>');
    // The stale abstract template must no longer match.
    expect(registry.matchStrict('old value')).toBeNull();
  });

  it('reports a hit rate over lookups', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'a <*>' });
    registry.matchStrict('a 1');
    registry.matchStrict('b 1');
    expect(registry.hitRate).toBeCloseTo(0.5, 6);
  });

  it('reports zero hit rate before any lookup', () => {
    expect(new TemplateRegistry().hitRate).toBe(0);
  });

  it('lists registered templates', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'a <*>' });
    registry.register({ clusterId: 2, typedTemplate: 'b <*>' });
    expect(registry.templates.map((t) => t.clusterId)).toEqual([1, 2]);
  });

  it('clears everything', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'a <*>' });
    registry.clear();
    expect(registry.size).toBe(0);
    expect(registry.matchStrict('a 1')).toBeNull();
    expect(registry.hitRate).toBe(0);
  });

  describe('refine-or-insert', () => {
    it('inserts when the registry is empty', () => {
      const registry = new TemplateRegistry();
      expect(registry.decide('a <*> b').action).toBe('insert');
    });

    it('inserts when the candidate is dissimilar', () => {
      const registry = new TemplateRegistry();
      registry.register({ clusterId: 1, typedTemplate: 'completely different text here' });
      expect(registry.decide('another <*> string entirely').action).toBe('insert');
    });

    it('merges when only placeholder/literal positions differ', () => {
      const registry = new TemplateRegistry({ mergeThreshold: 0.5 });
      registry.register({ clusterId: 1, typedTemplate: 'Node <*> reported disk usage 85 pct' });

      const decision = registry.decide('Node <*> reported disk usage <*> pct');
      expect(decision.action).toBe('merge');
      if (decision.action !== 'merge') throw new Error('unreachable');
      expect(decision.target.clusterId).toBe(1);
    });

    it('leaves the merged-into template exactly as it was', () => {
      // The decision used to carry a widened `merged` template — every position
      // where the two disagreed collapsed to `<*>` — and the pipeline wrote it over
      // the registered one. That replaces a verified template with a broader one:
      // the pair was indistinguishable afterwards, and so was every other event the
      // broader template happened to match. On HDFS, where templates are near
      // neighbours by construction, that is where 28.8pp of FTA went.
      //
      // A merge means "this candidate belongs to that event", not "rewrite that
      // event". The registered template is evidence the data plane already
      // committed to; a later answer may join it, never loosen it.
      const registry = new TemplateRegistry({ mergeThreshold: 0.5 });
      registry.register({ clusterId: 1, typedTemplate: 'Node <*> reported disk usage 85 pct' });

      expect(registry.decide('Node <*> reported disk usage <*> pct').action).toBe('merge');

      // Still the same template, still the same match set: the literal survives.
      expect(registry.getByClusterId(1)?.typedTemplate).toBe('Node <*> reported disk usage 85 pct');
      expect(registry.matchStrict('Node a reported disk usage 85 pct')).not.toBeNull();
      expect(registry.matchStrict('Node a reported disk usage 90 pct')).toBeNull();
    });

    it('never merges templates of different token counts', () => {
      const registry = new TemplateRegistry({ mergeThreshold: 0.1 });
      registry.register({ clusterId: 1, typedTemplate: 'a b c' });
      expect(registry.decide('a b c d').action).toBe('insert');
    });

    it('joins the event an identical candidate names', () => {
      // There used to be a `merged === target` guard that returned `insert` here,
      // because a merge that changed nothing looked pointless. It is the opposite:
      // an identical candidate is the one case where membership needs no inference,
      // and `insert` would register a second template for one event.
      const registry = new TemplateRegistry({ mergeThreshold: 0.9 });
      registry.register({ clusterId: 1, typedTemplate: 'same <*> text' });
      expect(registry.decide('same <*> text').action).toBe('merge');
    });

    it('treats equal literal overlap as fully similar', () => {
      const registry = new TemplateRegistry({ mergeThreshold: 0.99 });
      registry.register({ clusterId: 1, typedTemplate: 'only <*> placeholders' });
      const decision = registry.decide('only <*> placeholders');
      // Identical template -> it *is* that event, so the candidate joins it.
      expect(decision.action).toBe('merge');
    });
  });

  it('bounds candidate lookups', () => {
    const registry = new TemplateRegistry({ maxCandidates: 1 });
    registry.register({ clusterId: 1, typedTemplate: 'prefix <*> one' });
    registry.register({ clusterId: 2, typedTemplate: 'prefix <*> two' });
    // Only the first candidate is inspected, so the second never matches.
    expect(registry.matchStrict('prefix x two')).toBeNull();
    expect(registry.matchStrict('prefix x one')?.clusterId).toBe(1);
  });
});

describe('TemplateRegistry — empty and unmatched lookups', () => {
  it('does not match an empty line', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'alpha beta gamma' });
    expect(registry.matchStrict('')).toBeNull();
    expect(registry.matchLoose('   ')).toBeNull();
  });

  it('inserts every template when nothing is registered', () => {
    const registry = new TemplateRegistry();
    expect(registry.decide('alpha beta gamma')).toEqual({ action: 'insert' });
    expect(registry.decide('')).toEqual({ action: 'insert' });
  });
});

describe('TemplateRegistry — templates shared between clusters', () => {
  /**
   * Two clusters can legitimately hold the same typed template: two Drain clusters
   * that merged into one event, or a review answer that converged two clusters.
   * The compiled regex is keyed by template text, so replacing *one* of the two
   * must not uncompile the template the other still needs. When it did, the next
   * lookup dereferenced `undefined` and the whole run died.
   */
  it('keeps a shared compiled regex alive when one holder is re-registered', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'user <*> logged in' });
    registry.register({ clusterId: 2, typedTemplate: 'user <*> logged in' });

    registry.register({ clusterId: 1, typedTemplate: 'connection from <IP>' });

    const survivor = registry.matchStrict('user root logged in');
    expect(survivor?.clusterId).toBe(2);
  });

  it('drops the compiled regex once the last holder is gone', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'user <*> logged in' });
    registry.register({ clusterId: 2, typedTemplate: 'user <*> logged in' });

    registry.register({ clusterId: 1, typedTemplate: 'a <*> b' });
    registry.register({ clusterId: 2, typedTemplate: 'c <*> d' });

    expect(registry.matchStrict('user root logged in')).toBeNull();
    expect(registry.size).toBe(2);
  });

  it('survives clearing and re-registering the same template', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'user <*> logged in' });
    registry.clear();
    registry.register({ clusterId: 1, typedTemplate: 'user <*> logged in' });
    expect(registry.matchStrict('user alice logged in')?.clusterId).toBe(1);
  });
});

describe('TemplateRegistry — the data plane owns the text model', () => {
  it('matches through the supplied normaliser', () => {
    // A preprocessor that strips a request id leaves templates without it. Comparing
    // a template against the raw line can never match, and the registry silently
    // stops being a cache at all.
    const registry = new TemplateRegistry({
      normalize: (text) => text.replace(/^\[[0-9]+\]\s*/, ''),
    });
    registry.register({ clusterId: 1, typedTemplate: 'user <*> logged in' });

    expect(registry.matchStrict('[42] user alice logged in')?.clusterId).toBe(1);
  });

  it('keys buckets with the supplied tokenizer', () => {
    // Extra delimiters change the token count; a whitespace-derived key sends the
    // lookup to a bucket that does not exist and every line becomes a miss.
    const tokenize = (text: string) => text.split(/[\s,]+/).filter((token) => token.length > 0);
    const registry = new TemplateRegistry({
      tokenize,
      // The pair travels together: a tokenizer that consumes a delimiter must also
      // tell the registry how to spell the text it matches against.
      normalize: (text) => tokenize(text).join(' '),
    });
    registry.register({ clusterId: 2, typedTemplate: 'alpha beta gamma' });

    expect(registry.matchStrict('alpha,beta,gamma')?.clusterId).toBe(2);
  });

  it('uses the supplied lexicon for typed placeholders and abstraction', () => {
    const lexicon = DEFAULT_PLACEHOLDER_LEXICON.withNames(['ORDER_ID']);
    const registry = new TemplateRegistry({ lexicon });
    const entry = registry.register({
      clusterId: 3,
      typedTemplate: 'order <ORDER_ID> shipped',
    });

    expect(entry.abstractTemplate).toBe('order <*> shipped');
    expect(registry.matchStrict('order ord_00ff12ab shipped')?.clusterId).toBe(3);
  });

  it('keeps a literal angle run in the abstract template', () => {
    const registry = new TemplateRegistry();
    const entry = registry.register({ clusterId: 4, typedTemplate: 'at Thread.run(<init>)' });

    expect(entry.abstractTemplate).toBe('at Thread.run(<init>)');
    expect(registry.matchStrict('at Thread.run(<init>)')?.clusterId).toBe(4);
    expect(registry.matchStrict('at Thread.run(Thread.java:748)')).toBeNull();
  });

  it('advances the generated id counter past restored named templates', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'alpha one', id: 'tpl-7' });
    registry.register({ clusterId: 2, typedTemplate: 'beta two', id: 'custom' });

    const entry = registry.register({ clusterId: 3, typedTemplate: 'gamma three' });

    expect(entry.id).toBe('tpl-8');
    expect(registry.size).toBe(3);
    expect(registry.getByClusterId(1)?.typedTemplate).toBe('alpha one');
  });

  it('round-trips registry metrics and rejects malformed ones', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'alpha <NUM>' });
    registry.matchStrict('alpha 12');
    registry.matchStrict('nomatch');
    const metrics = registry.exportMetrics();
    expect(metrics).toEqual({ hits: 1, lookups: 2 });

    const restored = new TemplateRegistry();
    restored.importMetrics(metrics);
    restored.importMetrics({ hits: 5, lookups: 1 }); // hits > lookups is refused
    restored.importMetrics({ hits: -1, lookups: 2 });
    restored.importMetrics({ hits: 1.5, lookups: 2 });
    restored.importMetrics({ hits: 'x', lookups: 2 });
    restored.importMetrics({ hits: 1, lookups: -1 });
    restored.importMetrics({ hits: 1, lookups: 1.5 });
    restored.importMetrics(null);
    expect(restored.exportMetrics()).toEqual(metrics);
    expect(restored.hitRate).toBeCloseTo(0.5);
  });
});

describe('TemplateRegistry — clearing drops every index', () => {
  it('does not let a cleared template win the refine decision', () => {
    const registry = new TemplateRegistry({ mergeThreshold: 0.5 });
    for (let clusterId = 1; clusterId <= 3; clusterId += 1) {
      registry.register({
        clusterId,
        typedTemplate: `Node <*> reported disk usage ${clusterId} pct`,
      });
    }
    registry.clear();
    registry.register({ clusterId: 1, typedTemplate: 'Node <*> reported disk usage 85 pct' });

    const decision = registry.decide('Node <*> reported disk usage <*> pct');
    expect(decision.action).toBe('merge');
  });

  it('never reports a strict run-template match as loose', () => {
    const registry = new TemplateRegistry();
    registry.register({ clusterId: 1, typedTemplate: 'close <+> sent' });

    expect(registry.matchStrict('close 10 bytes sent')?.clusterId).toBe(1);
    expect(registry.matchLoose('close 10 bytes sent')).toBeNull();
  });
});
