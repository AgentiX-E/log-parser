/**
 * Log classification into extensible categories.
 *
 * Severity answers "how bad"; category answers "what is this about". The second
 * question has no standard, so instead of inventing a closed enum we ship a
 * small, well-documented default taxonomy and make the rule table a first-class
 * extension point: `extend()` returns a new classifier whose rules take
 * precedence over the built-ins, which is what a domain owner needs (billing,
 * payments, a specific middleware) without having to fork the vocabulary.
 *
 * Classification is deliberately lexical and deterministic. It runs before any
 * LLM is consulted, so it can never add a token of cost, and its verdicts can be
 * asserted in tests — a property that a "smart" classifier tends to lose.
 */

/** Categories shipped by default. Extensions may use any other string. */
export type BuiltinCategory =
  | 'system'
  | 'network'
  | 'storage'
  | 'database'
  | 'security'
  | 'performance'
  | 'lifecycle'
  | 'application'
  | 'unknown';

/** A category name: one of the built-ins, or any custom string. */
export type LogCategory = BuiltinCategory | (string & {});

/** One classification rule: a category plus the patterns that vote for it. */
export interface CategoryRule {
  /** Category assigned when this rule wins. Must be non-empty. */
  readonly category: string;
  /** Each pattern that matches contributes `weight` to the score. */
  readonly patterns: readonly RegExp[];
  /** Evidence contributed per matching pattern. Defaults to 1. */
  readonly weight?: number;
  /** Tie-break on equal scores; higher wins. Defaults to 0. */
  readonly priority?: number;
}

/** Construction options for {@link CategoryClassifier}. */
export interface CategoryClassifierOptions {
  /** Apply the built-in taxonomy first. Defaults to true. */
  readonly includeBuiltins?: boolean;
  /** Additional rules, evaluated before the built-ins. */
  readonly rules?: readonly CategoryRule[];
  /** Minimum score a category needs to be reported at all. Defaults to 1. */
  readonly minScore?: number;
}

/** Per-call options for {@link CategoryClassifier.classify}. */
export interface CategoryQueryOptions {
  /** Maximum number of categories to rank, including the winner. Defaults to 3. */
  readonly maxCategories?: number;
}

/** Outcome of classifying one line. */
export interface CategoryVerdict {
  /** Winning category, or `'unknown'` when nothing scored. */
  readonly category: LogCategory;
  /** 0 when nothing scored; otherwise a function of evidence and margin, in (0, 1]. */
  readonly confidence: number;
  /** Sources of the patterns that supported the winner. */
  readonly evidence: readonly string[];
  /** Score per category, only for categories that scored, in registration order. */
  readonly scores: ReadonlyMap<string, number>;
  /** Runners-up, best first, trimmed to `maxCategories - 1`. */
  readonly alternatives: ReadonlyArray<{ category: string; score: number }>;
}

/** Accumulated evidence for one category while scoring a line. */
interface Score {
  score: number;
  priority: number;
  readonly index: number;
  readonly evidence: string[];
}

interface NormalisedRule {
  readonly category: string;
  readonly patterns: readonly RegExp[];
  readonly weight: number;
  readonly priority: number;
}

/** Maximum number of categories returned by default. */
const DEFAULT_MAX_CATEGORIES = 3;

/** Digits kept when rounding a confidence value. */
const CONFIDENCE_PRECISION = 1000;

/**
 * Default taxonomy.
 *
 * Rules are intentionally narrow: many small patterns produce graded evidence,
 * whereas one broad pattern per category turns classification into a coin flip
 * between whichever regex happens to be listed first. Order matters only for
 * ties, and it runs from the most specific domain (security) to the most
 * generic (application), so a `connection refused` line about SQL is reported
 * as a database problem rather than a generic application error.
 */
export const BUILTIN_CATEGORY_RULES: readonly CategoryRule[] = [
  {
    category: 'security',
    patterns: [
      /\b(?:auth\w*|login|logout|sudo)\b/i,
      /\b(?:unauthori[sz]ed|forbidden|permission denied|access denied)\b/i,
      /\b(?:credential\w*|password|passwd|api[ _-]key|api[ _-]token)\b/i,
      /\b(?:ssh|tls|ssl|certificate|x509|kerberos)\b/i,
      /\b(?:firewall|intrusion|injection|csrf|xss|privilege escalation)\b/i,
    ],
  },
  {
    category: 'database',
    patterns: [
      /\b(?:sql|jdbc|odbc|plpgsql)\b/i,
      /\b(?:transaction|deadlock|rollback|isolation level|two-phase commit)\b/i,
      /\b(?:mysql|postgres\w*|mongo\w*|redis|sqlite|cassandra|hbase)\b/i,
      /\b(?:query|index scan|seq scan|table)\b/i,
      /\b(?:connection pool|db pool|prepared statement)\b/i,
    ],
  },
  {
    category: 'network',
    patterns: [
      /\b(?:socket|tcp|udp|ipv4|ipv6)\b/i,
      /\b(?:dns|resolv\w*|nameserver)\b/i,
      /\b(?:connect\w*|disconnect\w*|handshake)\b/i,
      /\b(?:packet|retransmit|mtu)\b/i,
      /\b(?:proxy|gateway|upstream|keep-?alive)\b/i,
      /\b(?:network|interface|eth\d+|bond\d+)\b/i,
    ],
  },
  {
    category: 'storage',
    patterns: [
      /\b(?:disk|volume|partition)\b/i,
      /\b(?:filesystem|file system|inode|mount\w*|fsync)\b/i,
      /\b(?:block device|blkdev|\/dev\/sd\w+)\b/i,
      /\b(?:raid|s3|bucket|blob)\b/i,
      /\b(?:datastream\w*|blockmap|checksum)\b/i,
    ],
  },
  {
    category: 'system',
    patterns: [
      /\bkernel\b/i,
      /\b(?:systemd|init|syslog)\b/i,
      /\b(?:boot|reboot|shutdown)\b/i,
      /\b(?:out of memory|oom[- ]?killer|segmentation fault|core dumped)\b/i,
      /\b(?:cpu|swap|dmesg|udev|acpi|irq)\b/i,
      /\b(?:process|pid)\b/i,
    ],
  },
  {
    category: 'lifecycle',
    patterns: [
      /\b(?:start(?:ing|ed)?|launch\w*)\b/i,
      /\b(?:stop(?:ping|ped)?|shutdown|shutting down|terminated|exiting)\b/i,
      /\b(?:restart\w*|reload\w*)\b/i,
      /\b(?:initiali[sz]\w*|bootstrap\w*|deploy\w*)\b/i,
      /\b(?:listening|ready to accept|started on port)\b/i,
    ],
  },
  {
    category: 'performance',
    patterns: [
      /\b(?:latency|p99|p95|p50)\b/i,
      /\b(?:slow|degraded|backpressure)\b/i,
      /\b(?:elapsed|duration|took \d+)\b/i,
      /\b(?:gc pause|garbage collect\w*)\b/i,
      /\b(?:throughput|qps|rps|throttl\w*)\b/i,
      /\b(?:timeout|timed out)\b/i,
    ],
  },
  {
    category: 'application',
    patterns: [
      /\b(?:exception|stack ?trace)\b/i,
      /\b(?:null ?pointer|nullreference|undefined is not)\b/i,
      /\b(?:assert\w*|invariant|validat\w*)\b/i,
      /\b(?:business|checkout|payment|invoice|cart|refund)\b/i,
      /\b(?:service layer|controller|use case)\b/i,
    ],
  },
];

/**
 * Lexical, deterministic log category classifier.
 *
 * Scoring is "count of independent matching patterns", weighted per rule. A
 * broad regex cannot outvote a specific one by matching the same text twice,
 * which keeps scores comparable across categories.
 */
export class CategoryClassifier {
  private readonly ruleList: readonly NormalisedRule[];
  private readonly minScore: number;

  constructor(options: CategoryClassifierOptions = {}) {
    const includeBuiltins = options.includeBuiltins ?? true;
    const declared = [...(options.rules ?? []), ...(includeBuiltins ? BUILTIN_CATEGORY_RULES : [])];

    this.ruleList = declared
      .map((rule) => normaliseRule(rule))
      .filter((rule): rule is NormalisedRule => rule !== undefined);
    this.minScore = options.minScore ?? 1;
  }

  /** Categories this classifier can emit, in registration order. */
  get categories(): readonly string[] {
    return this.ruleList.map((rule) => rule.category);
  }

  /**
   * Return a new classifier with extra rules.
   *
   * Extension rules are evaluated before the built-ins, so they win ties: when
   * a domain owner says a line is a billing event, that reading should not be
   * shadowed by the generic application vocabulary.
   */
  extend(rules: readonly CategoryRule[]): CategoryClassifier {
    return new CategoryClassifier({
      includeBuiltins: false,
      rules: [...rules, ...this.ruleList],
      minScore: this.minScore,
    });
  }

  /** Classify one line. */
  classify(text: string, options: CategoryQueryOptions = {}): CategoryVerdict {
    const maxCategories = Math.max(1, options.maxCategories ?? DEFAULT_MAX_CATEGORIES);
    const scored = new Map<string, Score>();

    for (const [index, rule] of this.ruleList.entries()) {
      let score = 0;
      const matched: string[] = [];
      for (const pattern of rule.patterns) {
        // `lastIndex` is irrelevant for non-global patterns, but reset anyway so
        // that a caller-supplied global regex cannot make scoring stateful.
        pattern.lastIndex = 0;
        if (pattern.test(text)) {
          score += rule.weight;
          matched.push(pattern.source);
        }
      }
      if (score === 0) continue;

      const previous = scored.get(rule.category);
      if (previous) {
        previous.score += score;
        previous.priority = Math.max(previous.priority, rule.priority);
        previous.evidence.push(...matched);
      } else {
        scored.set(rule.category, { score, priority: rule.priority, index, evidence: matched });
      }
    }

    // Equal scores are common with a lexical taxonomy, so the tie-break must be
    // explicit: the caller's priority first, then registration order.
    const ranked = [...scored.entries()]
      .filter(([, entry]) => entry.score >= this.minScore)
      .sort(
        (a, b) =>
          b[1].score - a[1].score || b[1].priority - a[1].priority || a[1].index - b[1].index,
      )
      .map(([category, entry]) => [category, entry.score] as const);

    const winner = ranked[0];
    if (!winner) {
      return {
        category: 'unknown',
        confidence: 0,
        evidence: [],
        scores: new Map(),
        alternatives: [],
      };
    }

    const [category, best] = winner;
    const second = ranked[1]?.[1] ?? 0;
    return {
      category,
      confidence: round3(confidenceOf(best, second)),
      evidence: scored.get(category)!.evidence,
      scores: new Map(ranked),
      alternatives: ranked
        .slice(1, maxCategories)
        .map(([name, score]) => ({ category: name, score })),
    };
  }
}

/**
 * Confidence grows with the amount of evidence and shrinks when a rival is
 * close. One isolated match earns 0.5, a lone match against a strong rival less;
 * four matches with no rival earn ~0.8. Never 0 and never above 1.
 */
function confidenceOf(best: number, second: number): number {
  const strength = best / (best + 1);
  const separation = second === 0 ? 1 : (best - second) / best;
  return strength * (0.5 + 0.5 * separation);
}

function round3(value: number): number {
  return Math.round(value * CONFIDENCE_PRECISION) / CONFIDENCE_PRECISION;
}

function normaliseRule(rule: CategoryRule): NormalisedRule | undefined {
  const category = rule.category?.trim();
  if (!category) {
    throw new Error('Category rule category must be a non-empty string');
  }
  if (rule.patterns.length === 0) return undefined;

  const weight = rule.weight ?? 1;
  if (!Number.isFinite(weight) || weight <= 0) {
    throw new Error(`Category rule "${category}" must use a positive weight`);
  }

  return { category, patterns: [...rule.patterns], weight, priority: rule.priority ?? 0 };
}
