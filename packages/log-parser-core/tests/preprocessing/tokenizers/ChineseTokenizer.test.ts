import { describe, it, expect } from 'vitest';
import {
  ChineseTokenizer,
  asSegmenter,
  type ChineseSegmenter,
} from '../../../src/preprocessing/tokenizers/ChineseTokenizer.js';

/** A backend that behaves like a working jieba binding. */
function workingSegmenter(): ChineseSegmenter & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    cut(text: string): string[] {
      calls.push(text);
      // Character-level output, so a test can tell this apart from a whitespace split.
      return [...text].filter((character) => character.trim().length > 0);
    },
  };
}

describe('ChineseTokenizer', () => {
  it('has id zh', () => {
    expect(new ChineseTokenizer().id).toBe('zh');
  });

  it('splits on whitespace when no backend is available', () => {
    expect(new ChineseTokenizer().tokenize('  测试 文本 ')).toEqual(['测试', '文本']);
  });

  it('returns no tokens for empty or whitespace-only input', () => {
    const tokenizer = new ChineseTokenizer();
    expect(tokenizer.tokenize('')).toEqual([]);
    expect(tokenizer.tokenize('   \t  ')).toEqual([]);
  });

  it('reports the fallback backend when the host has no working binding', () => {
    // The state of a host that never installed nodejieba, which is the default for
    // the published package.
    expect(new ChineseTokenizer().getBackend()).toBe('fallback');
  });

  it('uses an injected backend and reports it as native', () => {
    const segmenter = workingSegmenter();
    const tokenizer = new ChineseTokenizer(segmenter);

    expect(tokenizer.getBackend()).toBe('native');
    expect(tokenizer.tokenize('登录')).toEqual(['登', '录']);
    expect(segmenter.calls).toContain('登录');
  });

  it('drops empty tokens produced by the backend', () => {
    const tokenizer = new ChineseTokenizer({ cut: () => ['用户', ' ', '', '登录'] });

    expect(tokenizer.tokenize('用户登录')).toEqual(['用户', '登录']);
  });

  it('falls back when the backend throws per call', () => {
    // A binding can pass the probe and still fail later (dictionary unloaded, or a
    // line the addon cannot handle). One bad line must not fail the batch.
    let calls = 0;
    const tokenizer = new ChineseTokenizer({
      cut: () => {
        calls++;
        // Call 1 is the construction probe; call 2 is the tokenize request.
        if (calls === 1) return ['probe'];
        throw new Error('binding failure');
      },
    });

    expect(tokenizer.getBackend()).toBe('native');
    expect(tokenizer.tokenize('a b')).toEqual(['a', 'b']);
  });

  it('rejects an injected backend that cannot segment', () => {
    // A broken backend must not be reported as native: that would be the same lie
    // the discovery path used to tell.
    const tokenizer = new ChineseTokenizer({
      cut: () => {
        throw new Error('missing binding');
      },
    });

    expect(tokenizer.getBackend()).toBe('fallback');
    expect(tokenizer.tokenize('测试 文本')).toEqual(['测试', '文本']);
  });
});

describe('asSegmenter', () => {
  it('accepts a module that segments the probe', () => {
    const segmenter = workingSegmenter();

    expect(asSegmenter(segmenter)).toBe(segmenter);
  });

  it('rejects a module without a cut function', () => {
    expect(asSegmenter({})).toBeNull();
    expect(asSegmenter(null)).toBeNull();
    expect(asSegmenter(undefined)).toBeNull();
    expect(asSegmenter('nodejieba')).toBeNull();
  });

  it('rejects a loaded module whose native binding is missing', () => {
    // The failure mode observed in practice: `require` succeeds because the
    // JavaScript entry point is present, while every call throws.
    const broken = {
      cut(): string[] {
        throw new Error('nodejieba native binding was not found');
      },
    };

    expect(asSegmenter(broken)).toBeNull();
  });

  it('rejects a backend that returns something other than a non-empty array', () => {
    expect(asSegmenter({ cut: () => [] })).toBeNull();
    expect(asSegmenter({ cut: () => 'not an array' as unknown as string[] })).toBeNull();
  });
});
