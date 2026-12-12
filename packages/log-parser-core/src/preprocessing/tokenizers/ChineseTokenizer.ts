import type { ITokenizer } from './ITokenizer.js';

/**
 * A word segmenter: the small surface this tokenizer needs from a native backend.
 *
 * Declaring the surface instead of importing `nodejieba` keeps the native addon an
 * optional runtime accelerator: it is loaded through `require`, it is not a declared
 * dependency, and a host that never installs it still gets a working tokenizer.
 */
export interface ChineseSegmenter {
  /** Split text into words. */
  cut(text: string): string[];
}

/** The probe text: two words that any jieba dictionary segments. */
const PROBE = '测试文本';

/**
 * Chinese language tokenizer.
 *
 * Backends (chosen once, at construction):
 * 1. `native` — jieba via `nodejieba`, when the host installed a working binding
 * 2. `fallback` — whitespace split, adequate for mixed Chinese-English logs
 *
 * The fallback cannot split unsegmented Chinese (`用户登录成功` stays one token), so
 * `getBackend()` is part of the contract: callers that depend on real segmentation
 * must check it rather than assume that an installed package works.
 *
 * Availability is decided by *performing a real segmentation*, not by a successful
 * `require`. `nodejieba` is a native addon whose JavaScript entry point loads happily
 * while its compiled binding is missing — the common case when install scripts are
 * skipped or no prebuilt binary matches the host — so a `require` that returns an
 * object proves nothing. It previously made `getBackend()` report `native` for a
 * tokenizer that silently split on whitespace.
 */
export class ChineseTokenizer implements ITokenizer {
  readonly id = 'zh';
  private readonly segmenter: ChineseSegmenter | null;

  /**
   * @param segmenter - Explicit backend. Omit to discover `nodejieba` at runtime;
   *   pass one to supply another jieba binding, or to run without any.
   */
  constructor(segmenter?: ChineseSegmenter) {
    // An injected backend is probed like a discovered one: the guarantee that
    // `getBackend()` names a backend that actually segments holds either way.
    this.segmenter = segmenter === undefined ? discoverNodeJieba() : asSegmenter(segmenter);
  }

  tokenize(text: string): string[] {
    if (this.segmenter !== null) {
      try {
        return this.segmenter.cut(text).filter((token) => token.trim().length > 0);
      } catch {
        // A binding can load and still fail per call (dictionary or resource error).
        // Degrading here keeps one malformed line from failing a whole batch.
      }
    }
    return text.split(/\s+/).filter((token) => token.trim().length > 0);
  }

  /** Returns the backend that will actually be used. */
  getBackend(): 'native' | 'fallback' {
    return this.segmenter === null ? 'fallback' : 'native';
  }
}

/**
 * Accept a candidate backend only if it segments the probe text.
 *
 * Exported because this is the whole decision: a loaded module is not a working one,
 * and the check is the only thing standing between a caller and silently wrong
 * segmentation. Testing it directly does not require a native addon.
 *
 * @param value - A candidate module, typically the result of `require`.
 * @returns the candidate when it segments, otherwise `null`.
 */
export function asSegmenter(value: unknown): ChineseSegmenter | null {
  if (typeof (value as { cut?: unknown } | null)?.cut !== 'function') return null;

  const candidate = value as ChineseSegmenter;

  try {
    const probe = candidate.cut(PROBE);
    if (!Array.isArray(probe) || probe.length === 0) return null;
  } catch {
    // Loaded but unusable: the missing-native-binding case.
    return null;
  }

  return candidate;
}

/** Load `nodejieba` if the host has one; absence is a supported state. */
function discoverNodeJieba(): ChineseSegmenter | null {
  try {
    return asSegmenter(require('nodejieba'));
  } catch {
    return null;
  }
}
