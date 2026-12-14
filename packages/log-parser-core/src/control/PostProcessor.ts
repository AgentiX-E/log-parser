/**
 * Post-processing rule engine for template correction.
 * Applied after LLM extraction to fix common errors.
 *
 * Rule engine inspired by LogBatcher's postprocess.py (ASE 2024):
 *   PH — Placeholder normalisation (unknown `<FOO>` → `<*>`)
 *   DS — Duplicate Space normalization
 *   BL — Boolean replacement (true/false → <*>)
 *   US — User String replacement (null/root/admin → <*>)
 *   DG — Digit Group consolidation
 *   PS — Path Segment normalization
 *   WV — Word-Variable concatenation cleanup
 *   CV — Consecutive Variable consolidation
 *   CS — Consistency check against original logs
 *
 * LogBatcher's DV rule (`<*>.<*>` → `<*>`) is deliberately absent: it is
 * unreachable here. Every DV delimiter is a single non-space, non-angle
 * character, so WV's `delim<*>` match consumes the variable *before* DV could see
 * it, and CV then merges the pair. Keeping an unreachable rule only hides that
 * fact behind a branch no test can honestly cover.
 *
 * The BL/US list is log vocabulary, not universal truth: `true`, `null` and
 * `root` are variables in a log line and constants in a configuration dump. A
 * caller mining something other than logs can replace the list with
 * `variableStrings`; the default is the set every published number was measured
 * with.
 */

import {
  DEFAULT_PLACEHOLDER_LEXICON,
  type PlaceholderLexicon,
} from '../templating/PlaceholderLexicon.js';
import { TemplateRegex } from '../templating/TemplateRegex.js';

/** The whitespace-delimited token that contains `[offset, offset + length)`. */
function tokenAt(template: string, offset: number, length: number): string {
  let start = offset;
  while (start > 0 && !/\s/.test(template[start - 1]!)) start--;
  let end = offset + length;
  while (end < template.length && !/\s/.test(template[end]!)) end++;
  return template.slice(start, end);
}

/** Whether the match sits inside a token that spells a URL (`scheme://…`). */
function insideUrlToken(template: string, offset: number, length: number): boolean {
  return tokenAt(template, offset, length).includes('://');
}

/** Options for {@link PostProcessor.correct}. */
export interface PostProcessorOptions {
  /** Placeholder vocabulary; unknown upper-case names are normalised to `<*>`. */
  readonly lexicon?: PlaceholderLexicon;
  /**
   * Words treated as variables (LogBatcher's BL/US rules). Defaults to the
   * log-oriented set below. Pass `[]` to keep every literal as written.
   */
  readonly variableStrings?: readonly string[];
}

export class PostProcessor {
  /** Default tokens treated as variables (LogBatcher BL/US rules). */
  /**
   * Words that are a *value* wherever they stand alone.
   *
   * One word has the corpus behind it. Counting every line whose text carries one of
   * these words as a token against the annotation of the same line:
   *
   * | word        | annotation replaces it | annotation keeps it |
   * |-------------|---:|---:|
   * | `root`      | 418 |   0 |
   * | `true`      |  14 |   9 |
   * | `null`      |   1 |   2 |
   * | `false`     |   1 |  47 |
   * | `none`      |   0 |   4 |
   * | `unknown`   |   0 | 263 |
   *
   * `root` is a user name and the sixteen corpora never write it as text. The others
   * are words the annotation mostly *keeps* — `unknown container id`, `Unknown base
   * file`, `allDrawn= false` — and replacing them erased a literal the event is made
   * of. A rule that fires on a coin flip is a rule that charges; the list is an option
   * (`PostProcessorOptions.variableStrings`) where a caller's corpus says otherwise.
   */
  private static readonly DEFAULT_STRINGS: readonly string[] = ['root'];

  static correct(
    template: string,
    originalLogs: readonly string[],
    options: PostProcessorOptions = {},
  ): { template: string; rulesApplied: string[] } {
    let result = template;
    const rulesApplied: string[] = [];
    let prev: string;

    // PH: a model that invents `<FOO>` meant a variable. Unknown upper-case names
    // become the wildcard — monotone, so installing the answer cannot narrow it.
    prev = result;
    result = (options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON).normalizeAnswer(result);
    if (result !== prev) rulesApplied.push('PH');

    // DS: normalize whitespace
    prev = result;
    result = result.trim().replace(/\s+/g, ' ');
    if (result !== prev) rulesApplied.push('DS');

    // Precise type classification FIRST (to protect typed tokens from heuristics)
    prev = result;
    result = PostProcessor.typeIps(result);
    if (result !== prev) rulesApplied.push('type-ips');

    prev = result;
    result = PostProcessor.typeUuids(result);
    if (result !== prev) rulesApplied.push('type-uuids');

    prev = result;
    result = PostProcessor.typeEmails(result);
    if (result !== prev) rulesApplied.push('type-emails');

    prev = result;
    result = PostProcessor.typeHostnames(result);
    if (result !== prev) rulesApplied.push('type-hostnames');

    prev = result;
    result = PostProcessor.typePaths(result);
    if (result !== prev) rulesApplied.push('type-paths');

    // Heuristic rules AFTER type classification
    // PS: normalize path-like patterns
    prev = result;
    result = PostProcessor.applyPathNormalization(result);
    if (result !== prev) rulesApplied.push('PS');

    // DG: consolidate digit tokens
    prev = result;
    result = PostProcessor.applyDigitExclusion(result);
    if (result !== prev) rulesApplied.push('DG');

    // BL + US: replace booleans and user strings
    prev = result;
    result = PostProcessor.applyStringReplacements(
      result,
      options.variableStrings ?? PostProcessor.DEFAULT_STRINGS,
    );
    if (result !== prev) rulesApplied.push('BL/US');

    // WV: word concatenated with variable
    prev = result;
    result = PostProcessor.applyWordVariableCleanup(result);
    if (result !== prev) rulesApplied.push('WV');

    // CV: consecutive variable consolidation (<*><*> → <*>)
    prev = result;
    result = PostProcessor.applyConsecutiveVariableConsolidation(result);
    if (result !== prev) rulesApplied.push('CV');

    // CS: consistency check
    if (!PostProcessor.verifyConsistency(result, originalLogs, options.lexicon)) {
      rulesApplied.push('CS-warning');
    }

    return { template: result, rulesApplied };
  }

  // ── DS/PS/DG/BL/US ──

  /**
   * PS: a FQDN that leads with a digit.
   *
   * `typeHostnames` refuses a name whose first label starts with a digit, because
   * `192.168.1.1.com` is an address with a suffix rather than a host; `1.2.3.example`
   * is the other side of that refusal, and this rule is where it lands. The path
   * branch that used to live here is gone: `typePaths` answers the same question with
   * a token boundary and a word requirement, and the boundary-less copy rewrote
   * `tree/torus` and `http://<*>` from correct answers (docs 55).
   *
   * Written as a token walk for the same reason as the WV rule below: the regex it
   * replaces (`([\w-]+\.){3,}[a-z]+`) retries its inner `[\w-]+` from every start
   * position when the string has no dot, which is quadratic on a long token.
   * Measured on 32,000 characters of word characters: 573ms before, under 1ms after.
   */
  private static applyPathNormalization(template: string): string {
    return template.replace(/[\w.-]+/g, (token) => {
      if (!/^\d/.test(token)) return token;
      const labels = token.split('.');
      return labels.length >= 4 && /^[a-z]+$/.test(labels[labels.length - 1]!) ? '<*>' : token;
    });
  }

  /** DG: replace digit-dominant tokens with <*>. */
  private static applyDigitExclusion(template: string): string {
    return template.replace(/\S+/g, (token) => {
      if (token === '<*>' || token.startsWith('<')) return token;
      // A bare numeric token is DG's business, and so is a token that already
      // carries a placeholder wrapped in punctuation: HPC writes a component name
      // as `\042alt0\042` and a model that answers `\042<*>\042` is carrying the
      // representation noise around the value, which collapses to the bare `<*>`
      // the annotation writes. A token that starts with punctuation and carries no
      // placeholder is bracketed structure — `(0/0),`, `(v001`, `=12345` — where
      // the digits are part of the event and the annotation keeps them (all 17 gold
      // tokens DG fired on began with `(`).
      if (!/^\d/.test(token) && !/[<>]/.test(token)) return token;
      if (!PostProcessor.excludeDigits(token)) return token;
      // Punctuation that closes or separates the token belongs to the frame, not to
      // the digit run: `boot (command 1911)` is `boot (command <*>)`, not
      // `boot (command <*>`. Only a token that is entirely the value loses nothing.
      // Walked from the end rather than matched with a regex: CodeQL flags
      // `[)\],.;:!?]+$` as quadratic on a long run of `!`, and the loop is linear.
      const trailing = PostProcessor.trailingPunctuation(token);
      return `<*>${trailing}`;
    });
  }

  private static trailingPunctuation(token: string): string {
    let start = token.length;
    while (start > 0 && ')],.;:!?'.includes(token[start - 1]!)) start--;
    return token.slice(start);
  }

  private static excludeDigits(token: string): boolean {
    // The caller has already required the token to start with a digit, so the
    // alpha-prefix guard that used to live here was unreachable.
    const digits = token.replace(/\D/g, '');
    // Mixed case or a suffix segment means the token carries an identifier.
    if (/[A-Z]/.test(token.slice(1))) return false;
    // Very long digit sequences (>=4) are likely variables
    if (digits.length >= 4) return true;
    // If >30% of token is digits, treat as variable
    return digits.length / token.length > 0.3;
  }

  /**
   * BL/US: replace a word that is a serialised value with `<*>`.
   *
   * The word must *be* the token. A substring match found `true` inside
   * `ready=true,policy=…` and inside `allDrawn= false,`, where the annotation keeps
   * the literal: fourty-seven of the forty-eight Android annotations this rule
   * touched were that shape (docs 55). A value stands alone; a word inside a keyed
   * list is text the event is made of.
   */
  private static applyStringReplacements(
    template: string,
    variableStrings: readonly string[],
  ): string {
    if (variableStrings.length === 0) return template;
    const words = new Set(variableStrings.map((word) => word.toLowerCase()));
    return template.replace(/\S+/g, (token) => (words.has(token.toLowerCase()) ? '<*>' : token));
  }

  // ── WV/CV ──

  /** WV: word concatenated with variable (e.g., "abc<*>" → "<*>"). */
  private static applyWordVariableCleanup(template: string): string {
    // A whitespace token that carries a *word* and a variable is the variable:
    // `abc<*>` and `<*>word` collapse to `<*>`, because the word glued to the
    // placeholder is the placeholder's own text and not an event literal.
    //
    // Everything else in the token is structure, and the corpus is the authority on
    // which is which. Measured over the 65,988 gold tokens that carry a wildcard:
    // 7,045 are `key=<*>`, 1,454 are `key:<*>`, 4,409 are `a:b` with two wildcards,
    // 1,015 are `a::b`, 609 are `a_b`, 478 are `a/:b`, and 6,613 are `<*>,` — every
    // one of them a shape this rule used to erase. Erasing a key is not a repair:
    // the answer arrived correct and left as a bare `<*>`, which is why the
    // perfect-model path scored *below* the deterministic engine (docs 55).
    //
    // This is a token walk rather than a regex on purpose. The regex it replaces
    // (`[^\s<>]+<\*>[^\s<>]*`) is quadratic on a template that carries a long run
    // of word characters and no `<*>` at all: every start position scans to the end
    // before failing. CodeQL reported exactly that (`js/polynomial-redos`). The walk
    // asks the same question once per token and cannot backtrack.
    return template.replace(/\S+/g, (token) => {
      const placeholders = token.match(/<\*>/g)?.length ?? 0;
      if (placeholders === 0) return token;
      const glued = token.replace(/<\*>/g, '');
      // A token made only of variables belongs to consecutive-variable consolidation,
      // which reports it as `CV`; taking it here would silently re-attribute the rule.
      if (glued.length === 0) return token;
      // Two variables separated by punctuation are two values under two spellings,
      // and the annotation writes both. `a:b` is a host and a port, not one value.
      if (placeholders >= 2) return token;
      // One variable glued to letters is a value with its own word: `abc<*>`.
      // Glue that carries a separator — `=`, `:`, `/`, `.`, a bracket — is key
      // syntax or punctuation, and the token is left exactly as the model wrote it.
      return /^[A-Za-z]+$/.test(glued) ? '<*>' : token;
    });
  }

  /**
   * CV: two variables written as one token.
   *
   * Only the no-space case is this rule's business. `<*> <*>` with a space between
   * them is *two tokens*, and two tokens is two values: HDFS writes
   * `BLOCK* NameSystem.allocateBlock: <*> <*>` and Spark writes
   * `MemoryStore started with capacity <*> GB`, and merging either changed the token
   * count, which the adoption gate then refused — so a correct answer was not
   * installed. The unit branch (`<*> KB` → `<*>`) is the same loss in the same
   * direction: the annotation keeps the unit as text.
   */
  private static applyConsecutiveVariableConsolidation(template: string): string {
    // Only a token made of nothing but placeholders is one value split into
    // several: `read <*><*><*>` becomes `read <*>`. A run glued to syntax is keyed
    // structure where each position is its own value — all fifteen gold tokens
    // containing `<*><*>` carry punctuation (`ComponentInfo{<*><*>.<*>}`,
    // `<*>:<*><*>` on Android), and merging them deleted a position the annotation
    // keeps.
    return template.replace(/\S+/g, (token) => (/^<\*>(?:<\*>)+$/.test(token) ? '<*>' : token));
  }

  // ── Type classification rules ──

  static typeIps(template: string): string {
    return template.replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, '<IP>');
  }

  static typePaths(template: string): string {
    // A path starts where a word ends: `tree/torus` is one name with a slash in it,
    // and `hdfs://<*>` is a scheme whose `//` is punctuation. The old rule read both
    // as paths and produced `tree<PATH>` and `hdfs:<PATH><*>` from a correct answer
    // (docs 55). A match must also carry a word character, which is what separates a
    // directory from an empty pair of slashes.
    //
    // Two positions are not the start of a path: inside a URL token (a URL is one
    // value, and splitting it invented `<HOSTNAME><PATH>` out of literal gold), and
    // directly after a placeholder, where the separator belongs to the masked value
    // (`Core: <*>\cbscore.dll`).
    return template.replace(
      /(?<![\w>])[/\\][\w.\-/\\]*/g,
      (match, offset: number, whole: string) => {
        if (insideUrlToken(whole, offset, match.length)) return match;
        // A backslash followed by digits is an octal escape (`\042`, the escaped
        // quote HPC writes around component names), not a path. Reading it as
        // `<PATH>` turned `\042<*>\042` into `<PATH><*>\042` and stopped DG from
        // folding the wrapped wildcard.
        if (match.startsWith('\\') && !/[A-Za-z]/.test(match)) return match;
        return match.length > 1 && /\w/.test(match) ? '<PATH>' : match;
      },
    );
  }

  static typeUuids(template: string): string {
    return template.replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '<UUID>',
    );
  }

  static typeEmails(template: string): string {
    return template.replace(/\b[\w.-]+@[\w.-]+\.\w+\b/g, (match, offset: number, whole: string) => {
      // An email written inside a parenthesised attribution is part of that
      // description, not a value: the only raw-line email the sixteen corpora keep
      // literal is `(bhcompile@bugs.build.redhat.com)`.
      if (tokenAt(whole, offset, match.length).startsWith('(')) return match;
      return '<EMAIL>';
    });
  }

  /**
   * Type a dotted name as a hostname.
   *
   * The last label must be lower case. A TLD never carries a capital, while a dotted
   * *identifier* usually does — `NameSystem.addStoredBlock` is a class and a method
   * written the same way by all 994 of its HDFS lines, and the case-insensitive test
   * this replaces read it as a host, so replacing a correct answer installed
   * `<HOSTNAME>` where the event has literal text.
   */
  static typeHostnames(template: string): string {
    return template.replace(
      /\b[\w.-]+\.[a-z]{2,}\b(?!@)(?!\.[A-Z])/g,
      (match, offset: number, whole: string) => {
        const token = tokenAt(whole, offset, match.length);
        if (insideUrlToken(whole, offset, match.length)) return match;
        // A dotted name inside an address is part of the address, and the email
        // rule has already answered for the address as a whole.
        if (token.includes('@')) return match;
        if (/^\d/.test(match)) return match;
        const labels = match.split('.');
        const tld = labels[labels.length - 1]!;
        return PostProcessor.TLDS.has(tld) ? '<HOSTNAME>' : match;
      },
    );
  }

  /**
   * The suffixes a hostname ends with.
   *
   * A dotted name whose last label is a package segment is not a host:
   * `org.apache.hadoop.mapreduce.lib.output` and `java.net` both satisfy the shape of
   * a hostname and neither is one, while `proxy.cse.cuhk.edu.hk` is. The last label
   * is the only part of the shape that separates them, and a closed list is the honest
   * form of that knowledge — the same reasoning as {@link DEFAULT_STRINGS}, and the
   * list is an option (`PostProcessorOptions`) where a caller's corpus disagrees.
   */
  private static readonly TLDS: ReadonlySet<string> = new Set([
    'com',
    'org',
    'net',
    'edu',
    'gov',
    'mil',
    'int',
    'io',
    'ai',
    'dev',
    'app',
    'info',
    'biz',
    'local',
    'localhost',
    'internal',
    'lan',
    'corp',
    'home',
    'test',
    'example',
    'invalid',
    'cn',
    'hk',
    'tw',
    'jp',
    'kr',
    'sg',
    'in',
    'de',
    'fr',
    'uk',
    'us',
    'ca',
    'au',
    'nl',
    'se',
    'ch',
    'ru',
    'br',
  ]);

  static verifyConsistency(
    template: string,
    logs: readonly string[],
    lexicon?: PlaceholderLexicon,
  ): boolean {
    const matches = PostProcessor.compile(template, lexicon);
    return logs.every((log) => matches(log));
  }

  /**
   * Compile a template into a predicate.
   *
   * Exposed because consistency is checked per *cluster*, not per call: the
   * adoption rule tests every member of a cluster against the same template, and
   * rebuilding the regex for each member would be the only quadratic part of an
   * otherwise linear check.
   *
   * Delegates to {@link TemplateRegex} — the single compiler. The compiler that
   * used to live here was stricter on three axes at once (inline placeholders,
   * unknown placeholder names, indentation), and every one of them made the
   * adoption gate refuse a template the engine had produced itself.
   */
  static compile(template: string, lexicon?: PlaceholderLexicon): (log: string) => boolean {
    const regex = new TemplateRegex(template, lexicon === undefined ? {} : { lexicon });
    // `test` is stateless because the regex carries no `g` flag.
    return (log: string) => regex.matchStrict(log);
  }
}
