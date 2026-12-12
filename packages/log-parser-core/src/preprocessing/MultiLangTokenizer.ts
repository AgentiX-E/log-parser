import type { ITokenizer } from './tokenizers/ITokenizer.js';
import { EnglishTokenizer } from './tokenizers/EnglishTokenizer.js';
import { ChineseTokenizer } from './tokenizers/ChineseTokenizer.js';
import { JapaneseTokenizer } from './tokenizers/JapaneseTokenizer.js';
import { detectLanguage, type SupportedLanguage } from './LanguageDetector.js';

/** Configuration for {@link MultiLangTokenizer}. */
export interface MultiLangTokenizerOptions {
  /**
   * Detect the language of each line before segmenting it.
   *
   * Off by default at the pipeline level: detection costs a `franc-min` pass per
   * line and is only useful for text that is not space-separated. Turn it on for
   * CJK corpora, or pass your own tokenizer.
   */
  readonly languageDetection?: boolean;
  /** Language assumed when detection is off or inconclusive. Defaults to `'en'`. */
  readonly fallbackLanguage?: SupportedLanguage;
}

export class MultiLangTokenizer {
  private readonly tokenizers: Map<SupportedLanguage, ITokenizer>;
  private readonly detection: boolean;
  private readonly fallback: SupportedLanguage;

  constructor(
    customTokenizers?: Partial<Record<SupportedLanguage, ITokenizer>>,
    options: MultiLangTokenizerOptions = {},
  ) {
    this.tokenizers = new Map<SupportedLanguage, ITokenizer>();
    this.tokenizers.set('en', customTokenizers?.en ?? new EnglishTokenizer());
    this.tokenizers.set('zh', customTokenizers?.zh ?? new ChineseTokenizer());
    this.tokenizers.set('ja', customTokenizers?.ja ?? new JapaneseTokenizer());
    this.detection = options.languageDetection ?? true;
    this.fallback = options.fallbackLanguage ?? 'en';
  }

  tokenize(text: string): string[] {
    const lang = this.detection ? this.detectLanguage(text) : this.fallback;
    // The map is populated for every supported language in the constructor.
    const tokenizer = this.tokenizers.get(lang) ?? this.tokenizers.get(this.fallback)!;
    return tokenizer.tokenize(text);
  }

  private detectLanguage(text: string): SupportedLanguage {
    const direct = detectLanguage(text);
    if (direct !== 'other') return direct;
    // For unrecognized text, fall back to the configured language rather than
    // guessing: a Japanese tokenizer applied to English text produces one token per
    // character, which destroys clustering.
    return this.fallback;
  }
}
