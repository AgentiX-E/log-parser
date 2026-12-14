/**
 * Severity classification.
 *
 * Log level is the one classification axis that is fully specified by standards,
 * so it must not cost a token: RFC 5424 defines the numeric scale, RFC 3164 the
 * textual one, and every mainstream framework (log4j, Python logging, Go slog,
 * pino, Winston) prints a recognisable variant of it.
 *
 * The classifier reads, in order:
 *   1. an explicit structured field (when an adapter already extracted it),
 *   2. an RFC 5424 PRI prefix (`<34>`),
 *   3. a level token at a structural position (`[WARN]`, `INFO  [main]`, `level=error`),
 *   4. a standalone uppercase level word anywhere in the head of the line,
 *   5. an optional keyword fallback for lines that carry no level at all.
 *
 * Step 4 exists because real datasets prefix the level with a timestamp
 * (`081109 203615 148 INFO dfs.DataNode$PacketResponder: ...`), which defeats
 * every positional rule. It only accepts words that are known level aliases and
 * only in upper case, so ordinary prose is never read as a level.
 */

/** RFC 5424 severity scale, plus `unknown`. */
export type LogSeverity =
  | 'trace'
  | 'debug'
  | 'info'
  | 'notice'
  | 'warning'
  | 'error'
  | 'critical'
  | 'alert'
  | 'emergency'
  | 'unknown';

/** Numeric mapping compatible with OpenTelemetry `SeverityNumber`. */
export const SEVERITY_NUMBER: Readonly<Record<LogSeverity, number>> = {
  trace: 1,
  debug: 5,
  info: 9,
  notice: 10,
  warning: 13,
  error: 17,
  critical: 19,
  alert: 20,
  emergency: 22,
  unknown: 0,
};

/** Result of severity classification. */
export interface SeverityResult {
  readonly severity: LogSeverity;
  /** Where the decision came from, for auditing classifier quality. */
  readonly source: 'field' | 'syslog-pri' | 'token' | 'keyword' | 'none';
  /** 1 for an explicit level, 0.4 for a keyword guess, 0 when nothing was found. */
  readonly confidence: number;
}

/** Options for {@link SeverityClassifier}. */
export interface SeverityOptions {
  /**
   * Infer a level from keywords when the line carries none. Off by default:
   * a keyword guess is a weak signal and should be an explicit choice.
   */
  readonly keywordFallback?: boolean;
  /**
   * Which ecosystem's digits a numeric level belongs to. Defaults to `'pino'`.
   *
   * The digit `20` is `debug` in pino/bunyan and `info` in Python's `logging`,
   * which is the numbering a Python service prints through `%(levelno)s`.
   * `0`-`7` is RFC 5424 in both and is never reinterpreted, so the choice only
   * affects the `10`-`60` range.
   */
  readonly numericScale?: 'pino' | 'python';
}

/** Canonical spellings and their aliases. */
const ALIASES: ReadonlyMap<string, LogSeverity> = new Map<string, LogSeverity>([
  ['emerg', 'emergency'],
  ['emergency', 'emergency'],
  ['panic', 'emergency'],
  ['alert', 'alert'],
  ['crit', 'critical'],
  ['critical', 'critical'],
  ['fatal', 'critical'],
  ['severe', 'critical'],
  ['err', 'error'],
  ['error', 'error'],
  ['warn', 'warning'],
  ['warning', 'warning'],
  ['notice', 'notice'],
  ['info', 'info'],
  ['information', 'info'],
  ['debug', 'debug'],
  ['verbose', 'debug'],
  ['fine', 'debug'],
  ['trace', 'trace'],
  ['silly', 'trace'],
]);

/** RFC 5424 severities indexed by PRI value modulo 8. */
const SYSLOG_SCALE: readonly LogSeverity[] = [
  'emergency',
  'alert',
  'critical',
  'error',
  'warning',
  'notice',
  'info',
  'debug',
];

/**
 * pino / bunyan numeric levels. They live outside 0-7 so they cannot collide
 * with the RFC 5424 scale, and they are common enough in JSON logs to deserve
 * first-class handling rather than a shrug.
 */
const PINO_SCALE: ReadonlyMap<number, LogSeverity> = new Map<number, LogSeverity>([
  [10, 'trace'],
  [20, 'debug'],
  [30, 'info'],
  [40, 'warning'],
  [50, 'error'],
  [60, 'critical'],
]);

/**
 * Python `logging` levels. They overlap the pino digits with different meanings,
 * so a line that arrives as digits needs the caller to say which numbering it is
 * in; there is no way to tell from the number alone.
 */
const PYTHON_SCALE: ReadonlyMap<number, LogSeverity> = new Map<number, LogSeverity>([
  [10, 'debug'],
  [20, 'info'],
  [30, 'warning'],
  [40, 'error'],
  [50, 'critical'],
]);

const KEYWORD_LEVELS: ReadonlyArray<readonly [RegExp, LogSeverity]> = [
  [/\b(?:out of memory|oom-killer|segmentation fault|core dumped)\b/i, 'critical'],
  [/\b(?:failed|failure|refused|denied|exception|aborted|error)\b/i, 'error'],
  [/\b(?:retry|retrying|degraded|slow|throttl\w*)\b/i, 'warning'],
];

const PRI_PATTERN = /^<(\d{1,3})>/;

/**
 * Ordered extractors for a level token, each returning the raw level word.
 *
 * Positional forms come first: they encode where the framework puts the level,
 * which is far stronger evidence than the word itself. Upper case is required
 * for the standalone forms so that prose like "the error rate is 0.1" is never
 * mistaken for a level.
 */
const TOKEN_EXTRACTORS: readonly RegExp[] = [
  // Structured / logfmt / quoted JSON: `level=error`, `"severity":"WARN"`.
  //
  // The word is matched to its end, not to a fixed width. A nine-letter cap read
  // `level=information` as the truncated `informatio`, which normalises to
  // nothing, so the alias `information` was unreachable from a line even though
  // it existed in the table — the spelling was supported and unusable.
  /\b(?:level|severity|lvl)["']?\s*[=:]\s*["']?([A-Za-z]+)\b/i,
  // Leading token: `[INFO] x`, `WARN: x`, `SEVERE: x`, optionally after a PRI.
  /^(?:<\d{1,3}>\s*)?\s*\[?([A-Z]{3,})\]?(?=[\s:|\-.,]|$)/,
  // Python logging: `2024-01-01 12:00:00,123 - root - WARNING - msg`.
  /(?:^|\s)-\s*([A-Z]{3,})\s*-/,
  // log4j / java.util.logging: `2024-01-01 12:00:00,123 ERROR [main] ...`.
  /\s([A-Z]{3,})\s+\[/,
  // Bracketed token anywhere: `[WARN]`, `[ERR]`.
  /\[([A-Za-z]{3,})\]/,
];

/** A standalone upper-case word, used by the lowest-priority heuristic. */
const STANDALONE_UPPER = /\b([A-Z]{3,})\b/g;

/** Longest prefix of a line that is inspected for a level token. */
const HEAD_LENGTH = 200;

/** Classify the severity of a log line. */
export class SeverityClassifier {
  private readonly keywordFallback: boolean;
  private readonly numericScale: 'pino' | 'python';

  constructor(options: SeverityOptions = {}) {
    this.keywordFallback = options.keywordFallback ?? false;
    this.numericScale = options.numericScale ?? 'pino';
  }

  /**
   * @param line - Raw or template log line.
   * @param field - Severity already extracted by an adapter or structured parser.
   */
  classify(line: string, field?: string): SeverityResult {
    const fromField = field ? this.normalize(field) : undefined;
    if (fromField) return { severity: fromField, source: 'field', confidence: 1 };

    const pri = line.match(PRI_PATTERN);
    if (pri) {
      const value = Number(pri[1]);
      if (Number.isInteger(value) && value >= 0 && value <= 191) {
        return { severity: SYSLOG_SCALE[value % 8]!, source: 'syslog-pri', confidence: 1 };
      }
    }

    const token = this.findTokenLevel(line);
    if (token) return { severity: token, source: 'token', confidence: 0.95 };

    if (this.keywordFallback) {
      for (const [pattern, severity] of KEYWORD_LEVELS) {
        if (pattern.test(line)) return { severity, source: 'keyword', confidence: 0.4 };
      }
    }

    return { severity: 'unknown', source: 'none', confidence: 0 };
  }

  /** Normalise a free-form severity string into the RFC scale. */
  normalize(value: string): LogSeverity | undefined {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length === 0) return undefined;

    const alias = ALIASES.get(trimmed);
    if (alias) return alias;

    if (!/^\d{1,3}$/.test(trimmed)) return undefined;
    const numeric = Number(trimmed);
    if (numeric >= 0 && numeric <= 7) return SYSLOG_SCALE[numeric];
    return this.numericScale === 'python' ? PYTHON_SCALE.get(numeric) : PINO_SCALE.get(numeric);
  }

  private findTokenLevel(line: string): LogSeverity | undefined {
    const head = line.slice(0, HEAD_LENGTH);

    for (const extractor of TOKEN_EXTRACTORS) {
      const word = head.match(extractor)?.[1];
      if (!word) continue;
      const severity = this.normalize(word);
      if (severity) return severity;
    }

    // Last resort: the first standalone upper-case level word in the head.
    STANDALONE_UPPER.lastIndex = 0;
    for (let match = STANDALONE_UPPER.exec(head); match; match = STANDALONE_UPPER.exec(head)) {
      const severity = this.normalize(match[1]!);
      if (severity) return severity;
    }
    return undefined;
  }
}
