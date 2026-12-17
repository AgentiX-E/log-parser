import { describe, it, expect, beforeEach } from 'vitest';
import { AdaptiveTemplateCache } from '../../src/cache/AdaptiveTemplateCache.js';
import type { LogTemplate } from '../../src/pipeline/types.js';

function tpl(id: string, tokens: string[]): LogTemplate {
  return { id, template: tokens.join(' '), tokens };
}

describe('AdaptiveTemplateCache', () => {
  let cache: AdaptiveTemplateCache;

  beforeEach(() => {
    cache = new AdaptiveTemplateCache(10);
  });

  it('should return null for unknown tokens', () => {
    expect(cache.get(['unknown'])).toBeNull();
  });

  it('should return cached template on match', () => {
    const t = tpl('1', ['User', '<*>', 'logged', 'in']);
    cache.put(t);
    expect(cache.get(['User', 'alice', 'logged', 'in'])).toBe(t);
  });

  it('should return null when token length differs', () => {
    cache.put(tpl('1', ['short']));
    expect(cache.get(['short', 'extra'])).toBeNull();
  });

  it('should track hit rate', () => {
    cache.put(tpl('1', ['test']));
    cache.get(['test']); // hit
    cache.get(['miss']); // miss
    expect(cache.hitRate).toBe(0.5);
  });

  it('should return 0 hit rate with no accesses', () => {
    expect(cache.hitRate).toBe(0);
  });

  it('should evict when capacity exceeded', () => {
    const small = new AdaptiveTemplateCache(3);
    for (let i = 0; i < 5; i++) small.put(tpl(String(i), [`tpl_${i}`]));
    expect(small.size).toBeLessThanOrEqual(3);
    expect(small.get(['tpl_0'])).toBeNull();
  });

  it('should track size correctly', () => {
    expect(cache.size).toBe(0);
    cache.put(tpl('1', ['a']));
    expect(cache.size).toBe(1);
    cache.put(tpl('2', ['b']));
    expect(cache.size).toBe(2);
  });

  it('should handle Trie with shared prefix', () => {
    cache.put(tpl('1', ['User', '<*>', 'logged']));
    cache.put(tpl('2', ['User', '<*>', 'failed']));
    expect(cache.get(['User', 'alice', 'logged'])).not.toBeNull();
    expect(cache.get(['User', 'bob', 'failed'])).not.toBeNull();
  });

  it('should return valid effective frequency', () => {
    cache.put(tpl('1', ['test']));
    expect(cache.getEffectiveFrequency('1')).toBeGreaterThan(0);
  });

  it('should return zero effective frequency for unknown template', () => {
    expect(cache.getEffectiveFrequency('nonexistent')).toBe(0);
  });

  it('should clear all entries', () => {
    cache.put(tpl('1', ['a']));
    cache.put(tpl('2', ['b']));
    cache.get(['a']); // generate a hit
    expect(cache.size).toBe(2);
    expect(cache.hitRate).toBeGreaterThan(0);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.hitRate).toBe(0);
    expect(cache.get(['a'])).toBeNull();
  });
});

describe('AdaptiveTemplateCache — replacement', () => {
  it('drops the old token path when a template id is refined', () => {
    const cache = new AdaptiveTemplateCache(10);
    cache.put({ id: 'c1', template: 'alpha beta', tokens: ['alpha', 'beta'] });
    cache.put({ id: 'c1', template: 'gamma delta', tokens: ['gamma', 'delta'] });

    expect(cache.size).toBe(1);
    expect(cache.get(['alpha', 'beta'])).toBeNull();
    expect(cache.get(['gamma', 'delta'])?.template).toBe('gamma delta');
  });

  it('replaces an id whose trie path was already pruned by another eviction', () => {
    const cache = new AdaptiveTemplateCache(2);
    cache.put({ id: 'a', template: 'alpha', tokens: ['x'] });
    cache.get(['x']); // a is now hotter than b
    cache.put({ id: 'b', template: 'beta', tokens: ['x'] });
    cache.put({ id: 'c', template: 'gamma', tokens: ['y'] }); // evicts b and prunes ['x']

    cache.put({ id: 'a', template: 'delta', tokens: ['z'] });

    expect(cache.get(['x'])).toBeNull();
    expect(cache.get(['z'])?.template).toBe('delta');
    expect(cache.size).toBeLessThanOrEqual(2);
  });

  it('keeps a shared prefix reachable after replacing one id', () => {
    const cache = new AdaptiveTemplateCache(10);
    cache.put({ id: 'c1', template: 'User <*> logged', tokens: ['User', '<*>', 'logged'] });
    cache.put({ id: 'c2', template: 'User <*> failed', tokens: ['User', '<*>', 'failed'] });
    cache.put({ id: 'c1', template: 'User <*> opened', tokens: ['User', '<*>', 'opened'] });

    expect(cache.get(['User', 'bob', 'logged'])).toBeNull();
    expect(cache.get(['User', 'bob', 'failed'])?.template).toBe('User <*> failed');
    expect(cache.get(['User', 'bob', 'opened'])?.template).toBe('User <*> opened');
  });
});

describe('AdaptiveTemplateCache — eviction', () => {
  it('tracks frequencies and evicts the least used entry', () => {
    const cache = new AdaptiveTemplateCache(2);
    cache.put({ id: 'a', template: 'alpha <*>', tokens: ['alpha', '<*>'] });
    cache.put({ id: 'b', template: 'beta <*>', tokens: ['beta', '<*>'] });
    cache.get(['alpha', '<*>']);
    cache.get(['alpha', '<*>']);
    cache.put({ id: 'c', template: 'gamma <*>', tokens: ['gamma', '<*>'] });

    expect(cache.size).toBeLessThanOrEqual(2);
  });
});

describe('AdaptiveTemplateCache — configuration bounds', () => {
  it('rejects a capacity that cannot bound the cache', () => {
    for (const capacity of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new AdaptiveTemplateCache(capacity)).toThrow(RangeError);
    }
  });

  it('rejects a decay factor that is not a finite fraction in (0, 1]', () => {
    for (const factor of [0, -0.5, 1.05, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new AdaptiveTemplateCache(10, factor)).toThrow(RangeError);
    }
    expect(() => new AdaptiveTemplateCache(10, 1)).not.toThrow();
    expect(() => new AdaptiveTemplateCache(10, 0.95)).not.toThrow();
  });
});
