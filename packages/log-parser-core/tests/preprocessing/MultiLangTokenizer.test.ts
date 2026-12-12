import { describe, it, expect } from 'vitest';
import { MultiLangTokenizer } from '../../src/preprocessing/MultiLangTokenizer.js';

describe('MultiLangTokenizer', () => {
  it('tokenizes English text', () => {
    const tokenizer = new MultiLangTokenizer();
    const result = tokenizer.tokenize('User alice logged in');
    expect(result.length).toBeGreaterThan(0);
    expect(result).toContain('User');
    expect(result).toContain('alice');
  });

  it('tokenizes arbitrary text with whitespace split (I1 fallback)', () => {
    const tokenizer = new MultiLangTokenizer();
    const result = tokenizer.tokenize('测试 测试');
    expect(result.length).toBeGreaterThan(0);
  });

  it('returns empty array for empty string', () => {
    const tokenizer = new MultiLangTokenizer();
    expect(tokenizer.tokenize('')).toEqual([]);
  });

  it('returns empty array for whitespace only', () => {
    const tokenizer = new MultiLangTokenizer();
    expect(tokenizer.tokenize('   ')).toEqual([]);
  });

  it('accepts custom tokenizers', () => {
    const customEn = { id: 'en-custom' as const, tokenize: (t: string) => t.split(' ') };
    const tokenizer = new MultiLangTokenizer({ en: customEn });
    const result = tokenizer.tokenize('hello world');
    expect(result).toEqual(['hello', 'world']);
  });

  it('uses default tokenizers when custom not provided', () => {
    const tokenizer = new MultiLangTokenizer();
    expect(tokenizer.tokenize('hello world').length).toBeGreaterThan(0);
  });
});

describe('MultiLangTokenizer — language routing', () => {
  it('falls back to the English tokenizer for unrecognised text', () => {
    const tokenizer = new MultiLangTokenizer();
    const tokens = tokenizer.tokenize('***___123');
    expect(Array.isArray(tokens)).toBe(true);
  });
});

describe('MultiLangTokenizer — configuration', () => {
  /** A tokenizer that splits on every character, used to observe routing. */
  const charSplitter = {
    id: 'test/char',
    tokenize: (text: string) => [...text].filter((char) => char.trim().length > 0),
  };

  it('routes through the configured fallback language when detection is off', () => {
    const tokenizer = new MultiLangTokenizer(
      { zh: charSplitter },
      { languageDetection: false, fallbackLanguage: 'zh' },
    );
    expect(tokenizer.tokenize('用户登录')).toEqual(['用', '户', '登', '录']);
  });

  it('uses the custom tokenizer for the detected language when detection is on', () => {
    const tokenizer = new MultiLangTokenizer({ zh: charSplitter }, { languageDetection: true });
    expect(tokenizer.tokenize('用户登录失败异常')).toHaveLength(8);
  });

  it('falls back to the configured language for text it cannot classify', () => {
    // 'other' used to hard-code English; a caller that mines mostly Chinese text must
    // be able to say so once instead of per line.
    const tokenizer = new MultiLangTokenizer(
      { zh: charSplitter },
      { languageDetection: true, fallbackLanguage: 'zh' },
    );
    expect(tokenizer.tokenize('x')).toEqual(['x']);
  });
});
