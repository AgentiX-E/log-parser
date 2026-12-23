/**
 * The placeholder vocabulary — one definition of what a variable looks like.
 *
 * A template is a sequence of tokens; some are literals (`user`) and some stand
 * for a value (`<*>`, `<NUM>`, `<IP>`). Four pieces of this codebase used to
 * answer "is this token a placeholder?" independently, and the four answers had
 * drifted apart:
 *
 * | site                        | vocabulary                      | unknown `<NAME>` |
 * |-----------------------------|---------------------------------|------------------|
 * | `TemplateCanonicalizer`     | any `<Name>`                    | placeholder      |
 * | `placeholders.ts`           | any `<...>`                     | placeholder      |
 * | `TemplateRegex`             | IP NUM HEX PATH UUID EMAIL …    | `\S+` (wildcard) |
 * | `PostProcessor.templateToRegex` | IP NUM UUID EMAIL HOSTNAME PATH TIMESTAMP `*` | **literal text** |
 *
 * Each drift had a cost, and the last one was the expensive one. The masking
 * chain emits `<BLOCK_ID>` and `<HEX>`; `PostProcessor` did not know those names,
 * so it escaped them as literal text. `selectAdoptionTargets` then demanded that a
 * member line contain the characters `<BLOCK_ID>`, which no line ever does:
 *
 * ```text
 * template  PacketResponder <NUM> for block <BLOCK_ID> terminating     ← produced by the engine
 * member    PacketResponder 1 for block blk_38865049064139660 …
 * regex     ^PacketResponder \S+ for block <BLOCK_ID> terminating$     ← can never match
 * ```
 *
 * Measured over the 14 Loghub-2.0 corpora that are public in the 2k slice: **208
 * of 1,156 clusters (18.0%) produced a template that their own adoption gate
 * refuses**, and HDFS is 16 of 16. Every one of those clusters is a cluster a
 * model can never repair, because a review answer is discarded by the same gate.
 * That is not a conservative default; it is a silent dead path.
 *
 * Two further classes came from the same root, found by the same measurement:
 *
 * - **inline placeholders** (`id[<HEX>]`, `node-<*>`) — 110 of the 205 failures on
 *   a ten-corpus slice. `PostProcessor` only recognised a placeholder when it was
 *   an entire token, so anything the masking chain wrote *inside* a token became
 *   literal text.
 * - **indentation and double spaces** — 18 failures: templates are whitespace
 *   normalised, member lines are not, and a `^…$` anchored match saw the
 *   difference. `TemplateRegex` already tolerated it; the other compiler did not.
 *
 * Hence this module: a vocabulary that names every placeholder the system can
 * emit, an honest rule for tokens it cannot classify, and a single place to extend
 * it when a caller installs a custom masking chain.
 *
 * The rule for unknown names is deliberately asymmetric:
 *
 * - **compilation treats `<name>` with an unknown name as literal text.** Guessing
 *   that `<init>` is a variable is how a Java stack frame, an XML tag or a C++
 *   template argument loses its identity — and `toAbstractTemplate` used to do
 *   exactly that, rewriting `at java.lang.Thread.run(<init>)` into `…(<*>)`.
 * - **model answers are normalised, not compiled.** A language model that invents
 *   `<FOO>` meant a variable; `PostProcessor` rewrites an unknown upper-case name
 *   to `<*>`, which is monotone (a wildcard covers whatever `<FOO>` covered) and is
 *   therefore safe to install. It never guesses in the other direction.
 */

/** One placeholder name and the pattern that validates its span in a raw line. */
export interface PlaceholderType {
  /** Name as it appears inside the angle brackets. */
  readonly name: string;
  /** Regex source matched against one whitespace-free span. */
  readonly pattern: string;
}

/**
 * Patterns for every placeholder this project can emit.
 *
 * A pattern must match exactly one token — no whitespace — because a placeholder
 * position is one Drain token. Types absent from the chain (`TIMESTAMP`, `URL`)
 * are here because a model may answer with them and the gate must still read
 * them as variables rather than literal text.
 */
const PLACEHOLDER_PATTERNS: Readonly<Record<string, string>> = {
  // ── Emitted by the default masking chain ──
  IP: String.raw`(?:\d{1,3}\.){3}\d{1,3}`,
  BLOCK_ID: String.raw`blk_[-\d]+(?:_[-\d]+)*`,
  // The selector index of an Objective-C method signature, produced by `OBJC_BLOCK`.
  OBJC_BLOCK: String.raw`__\d+`,
  // A scheduler entity id, produced by the `COMPOSITE_ID` masking rule. Listed so a
  // template carrying it compiles to a wildcard instead of demanding the characters
  // `<COMPOSITE_ID>` from a member line that never contains them.
  NAMESPACE: String.raw`[A-Za-z0-9][\w.-]*[A-Za-z0-9]|[A-Za-z0-9]`,
  LOGGER: String.raw`[a-z][\w-]*(?:\.[a-z0-9][\w-]*)+`,
  COMPOSITE_ID: String.raw`(?:attempt|appattempt|container|application|broadcast|task|job|jvm|rdd|stage|executor)_[\w-]*\d[\w-]*`,
  // A bundle id used as a call target, produced by the `BUNDLE_CALL` masking rule: the
  // whole namespace is the value and only the call's arguments survive.
  BUNDLE_CALL: String.raw`[a-z][a-z0-9-]*\.[a-z0-9][\w-]*\.[A-Z][\w-]*`,
  // A parameterised class name used as a call target, produced by `GENERIC_CALL`.
  GENERIC_CALL: String.raw`[A-Za-z][\w]*(?:<[^<>()\s]+>)+`,
  // An identifier that carries a digit or an underscore, which is what makes it a
  // value rather than a level tag. The brackets around it are literal and stay.
  BRACKET_ID: String.raw`[A-Za-z][\w.-]*(?:_|\d)[\w.-]*`,
  // A request target plus its protocol, produced by the `HTTP_TARGET` masking rule.
  // Recognised so `toAbstractTemplate` reads it as a value rather than as literal text.
  HTTP_TARGET: String.raw`\S+ HTTP/\d+(?:\.\d+)?`,
  UUID: String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{32}`,
  EMAIL: String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
  // A hardware address run, produced by the `MAC` masking rule: six pairs, or more when
  // a corpus concatenates two ids. Listed so a template carrying it compiles to a
  // wildcard instead of demanding the characters `<MAC>` from a line that holds an
  // address.
  MAC: String.raw`[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5,}`,
  // A date written in words, produced by the `ALPHA_DATE` masking rule.
  ALPHA_DATE: String.raw`(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\s+\d{4}`,
  // A URI with its scheme, produced by the `URI` masking rule. The scheme stays literal in
  // the template and the span after `://` is the value.
  URI: String.raw`[^\s<>]+`,
  // A list of consecutively numbered siblings read as one value, produced by the
  // `SEQUENCE` masking rule. It reaches a template as one token, and the pattern is the
  // same run the rule matches so that a member line validates against it.
  SEQUENCE: String.raw`[A-Za-z]{2,}\d+(?:\s+[A-Za-z]{2,}\d+){7,}`,
  // A user name introduced by `for user`, produced by the `USER` masking rule.
  USER: String.raw`[A-Za-z_][\w.@-]*`,
  // A `#`-joined list of numbers read as one field, produced by the `NUMBER_LIST` masking
  // rule. The pattern is the run the rule matches, so a member line validates against the
  // placeholder its own template carries.
  NUMBER_LIST: String.raw`[0-9]+(?:#+[0-9]+)+`,
  // `0x`-prefixed, or at least four hex digits with a letter in them. The letter
  // requirement is what keeps a plain decimal from being read as hex — without it a
  // seven-digit value and a nine-digit value in two lines of one event would be typed
  // differently and split the template in two.
  HEX: String.raw`(?:0[xX][0-9a-fA-F]+|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{4,}|[eE][0-9a-fA-F]{2,}x)`,
  HOSTNAME: String.raw`(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}`,
  // A cluster member named with hyphens and a numeric suffix (`msra-sa-41`,
  // `mesos-master-1`), produced by the hyphenated-host rule in an address position. It
  // is its own name because the pattern is its own: the dotted `HOSTNAME` above cannot
  // validate a name with no dot, and a template whose placeholder refuses the token the
  // chain derived it from denies its own members at the validation gates.
  HYPHEN_HOST: String.raw`[a-z][a-z0-9]*(?:-[a-z0-9]+)*-\d{1,4}`,
  // A class or driver name used as a qualifier, produced by the `QUALIFIER` masking rule.
  // The pattern is the rule's own guard — a digit inside the identifier — so a member line
  // validates against the placeholder its template carries, and `CCFile::captureLogRun`
  // (no digit, and the event's own wording) is never asked to.
  QUALIFIER: String.raw`[A-Za-z][\w-]*\d[\w-]*`,
  PATH: String.raw`(?:/|[A-Za-z]:[\\/])[^\s<>]*`,
  // A leading-star IRQ bitmask (`*14`), emitted by the `STAR_BITMASK` rule.
  STAR_BITMASK: String.raw`\*\d+`,
  // A GSI range (`0-23`), emitted by the `GSI_RANGE` rule.
  GSI_RANGE: String.raw`\d+-\d+`,
  // An object identity hash after `@` (`7317849d`), emitted by the `OBJECT_HASH` rule.
  OBJECT_HASH: String.raw`[0-9a-fA-F]{5,8}`,
  // A digit-bearing member or selector name, emitted by the `MEMBER` rules.
  MEMBER: String.raw`[A-Za-z_]\w*\d\w*`,
  NUM: String.raw`[+-]?(?:\d+(?:[.,]\d+)*|\.\d+)`,
  /** The generic wildcard. Every other placeholder is a refinement of this one. */
  '*': String.raw`\S+`,
  /**
   * The run placeholder: one or more contiguous tokens.
   *
   * Registered here so that it *abstracts* to `<*>` — the annotation has no notation for
   * "a wildcard over several tokens", and the abstract form is what scoring reads. The
   * pattern is its minimum on purpose: every regex-based gate then under-reads a run,
   * which refuses a write it could have made rather than one it should not have. The full
   * range is matched by `RunTemplate`, which walks tokens instead of backtracking.
   */
  '+': String.raw`\S+`,

  // ── Emitted only by callers or model answers ──
  // Field values that the chain collapses as one span: cron's `next day:` value,
  // intent key/value fields, quoted tags and the boolean/literal constants.
  FIELD_VALUE: String.raw`\S+`,
  INTENT_VALUE: String.raw`\S+`,
  QUOTED_VALUE: String.raw`\S+`,
  LITERAL_VALUE: String.raw`\S+`,
  // A `host:host` pair joined by a colon, produced by the `HOST_PAIR` masking rule.
  HOST_PAIR: String.raw`[a-z][\w-]*(?:\.[\w-]+)+:[a-z][\w-]*(?:\.[\w-]+)+`,
  HOST_PORT: String.raw`[\w][\w.-]*\.[\w.-]+:\d+`,
  SYSLOG_NUM: String.raw`\d+`,
  TIMESTAMP: String.raw`\d{4}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?`,
  URL: String.raw`[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s<>]+`,
};

/** Every built-in placeholder type, wildcard included. */
export const DEFAULT_PLACEHOLDER_TYPES: readonly PlaceholderType[] = Object.freeze(
  Object.entries(PLACEHOLDER_PATTERNS).map(([name, pattern]) => ({ name, pattern })),
);

/** Fallback pattern for a name that carries no specific shape. */
const GENERIC_PATTERN = String.raw`\S+`;

/** An angle-bracketed run with no whitespace: `<*>`, `<NUM>`, `<BLOCK_ID>`. */
const ANGLE_RUN = /<[^<>\s]+>/g;

/** Upper-case identifier: the convention a model uses when it means a variable. */
const UPPER_CASE_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * A set of placeholder names, each with an optional validation pattern.
 *
 * Instances are immutable; {@link withNames} returns a new one, so a pipeline that
 * extends the vocabulary for its own masking chain cannot change the behaviour of
 * another pipeline in the same process.
 */
export class PlaceholderLexicon {
  private readonly patterns: ReadonlyMap<string, string>;

  constructor(types: Iterable<PlaceholderType> = DEFAULT_PLACEHOLDER_TYPES) {
    const patterns = new Map<string, string>();
    for (const type of types) patterns.set(type.name, type.pattern);
    // The wildcard is not optional: every template may contain it, and a lexicon
    // without it would compile `<*>` as literal text.
    if (!patterns.has('*')) patterns.set('*', GENERIC_PATTERN);
    this.patterns = patterns;
  }

  /** Names in this vocabulary, registration order. */
  get names(): readonly string[] {
    return [...this.patterns.keys()];
  }

  /** True when the name is a known placeholder type. */
  has(name: string): boolean {
    return this.patterns.has(name);
  }

  /**
   * Pattern used to validate a placeholder's span in a raw line.
   *
   * An unknown name yields `\S+`: a caller that registers `<ORDER_ID>` without a
   * pattern gets a wildcard, which is exactly what `<*>` would have matched.
   */
  patternFor(name: string): string {
    return this.patterns.get(name) ?? GENERIC_PATTERN;
  }

  /**
   * True when the **whole** token is a placeholder.
   *
   * `id[<HEX>]` is not a placeholder token even though it contains one; callers
   * that ask this question are comparing token sequences, where only whole tokens
   * occupy a position.
   */
  isPlaceholderToken(token: string): boolean {
    if (token.length < 3 || !token.startsWith('<') || !token.endsWith('>')) return false;
    const name = token.slice(1, -1);
    return name === '*' || this.patterns.has(name);
  }

  /**
   * Collapse every **known** placeholder in a template to `<*>`.
   *
   * Inline occurrences are collapsed too (`node-<NUM>` → `node-<*>`), because the
   * abstract form is a scoring and identity key, not a matcher. Unknown angle
   * runs are left exactly as written: `<init>` is a literal, and turning it into a
   * wildcard would make two stack frames indistinguishable.
   */
  abstractTemplate(template: string): string {
    return template.replace(ANGLE_RUN, (match) => {
      const name = match.slice(1, -1);
      return name === '*' || this.patterns.has(name) ? '<*>' : match;
    });
  }

  /** Return a new lexicon with these types added, existing patterns kept. */
  with(types: Iterable<PlaceholderType>): PlaceholderLexicon {
    const merged = new Map(this.patterns);
    for (const type of types) merged.set(type.name, type.pattern);
    return new PlaceholderLexicon([...merged].map(([name, pattern]) => ({ name, pattern })));
  }

  /**
   * Return a new lexicon that also accepts these names as variables.
   *
   * Used when a caller installs a custom masking chain: the chain is the authority
   * on what it emits, so its `maskName`s become part of the vocabulary.
   */
  withNames(names: Iterable<string>): PlaceholderLexicon {
    return this.with([...names].map((name) => ({ name, pattern: this.patternFor(name) })));
  }

  /**
   * Normalise a model answer: unknown upper-case placeholder names become `<*>`.
   *
   * Only the monotone direction is taken. A model that writes `<FOO>` meant a
   * variable, and `<*>` matches everything `<FOO>` would have matched; keeping
   * `<FOO>` instead would make the answer fail every gate for a reason nobody can
   * see. A literal `<ok>` is lower-case and is never touched.
   */
  normalizeAnswer(template: string): string {
    return template.replace(ANGLE_RUN, (match) => {
      const name = match.slice(1, -1);
      if (name === '*' || this.patterns.has(name)) return match;
      return UPPER_CASE_NAME.test(name) ? '<*>' : match;
    });
  }
}

/** The vocabulary used when no masking chain is configured. */
export const DEFAULT_PLACEHOLDER_LEXICON = new PlaceholderLexicon();
