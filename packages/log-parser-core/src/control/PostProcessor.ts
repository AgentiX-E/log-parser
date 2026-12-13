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
  private static readonly DEFAULT_STRINGS: readonly string[] = [
    'null',
    'root',
    'true',
    'false',
    'none',
    'unknown',
    'undefined',
  ];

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

  /** PS: replace path-like tokens with <*>. */
  private static applyPathNormalization(template: string): string {
    return (
      template
        .replace(/\/[\w./-]*\/?/g, (match) => {
          return match.includes('/') && match.length > 3 ? '<*>' : match;
        })
        // FQDN: four or more dot-separated labels with an alphabetic last one.
        //
        // Written as a token walk for the same reason as the WV rule below: the
        // regex it replaces (`([\w-]+\.){3,}[a-z]+`) retries its inner `[\w-]+` from
        // every start position when the string has no dot, which is quadratic on a
        // long token. Measured on 32,000 characters of word characters: 573ms before,
        // under 1ms after.
        .replace(/[\w.-]+/g, (token) => {
          const labels = token.split('.');
          return labels.length >= 4 && /^[a-z]+$/i.test(labels[labels.length - 1]!) ? '<*>' : token;
        })
    );
  }

  /** DG: replace digit-dominant tokens with <*>. */
  private static applyDigitExclusion(template: string): string {
    return template.replace(/\S+/g, (token) => {
      if (token === '<*>' || token.startsWith('<')) return token;
      return PostProcessor.excludeDigits(token) ? '<*>' : token;
    });
  }

  private static excludeDigits(token: string): boolean {
    const digits = token.replace(/\D/g, '');
    if (digits.length === 0) return false;
    // Keep if first char is alpha or contains uppercase (mixed semantic content)
    if (/^[a-zA-Z]/.test(token) || /[A-Z]/.test(token.slice(1))) return false;
    // Very long digit sequences (>4) are likely variables
    if (digits.length >= 4) return true;
    // If >30% of token is digits, treat as variable
    return digits.length / token.length > 0.3;
  }

  /** BL/US: replace known variable-like strings with <*>. */
  private static applyStringReplacements(
    template: string,
    variableStrings: readonly string[],
  ): string {
    let result = template;
    for (const str of variableStrings) {
      const regex = new RegExp(`\\b${str}\\b`, 'gi');
      result = result.replace(regex, '<*>');
    }
    return result;
  }

  // ── WV/CV ──

  /** WV: word concatenated with variable (e.g., "abc<*>" → "<*>"). */
  private static applyWordVariableCleanup(template: string): string {
    // A whitespace token that carries a variable is the variable: `abc<*>`,
    // `<*>word` and `<*>word<*>` all collapse to `<*>`, because the word glued to
    // the placeholder is the placeholder's own text and not an event literal.
    //
    // This is a token walk rather than a regex on purpose. The regex it replaces
    // (`[^\s<>]+<\*>[^\s<>]*`) is quadratic on a template that carries a long run
    // of word characters and no `<*>` at all: every start position scans to the end
    // before failing. CodeQL reported exactly that (`js/polynomial-redos`). The walk
    // asks the same question once per token and cannot backtrack.
    //
    // Three shapes are deliberately *not* this rule's business, and each has a
    // reason: a token made only of variables (`<*><*><*>`), which consecutive-variable
    // consolidation owns and reports as `CV`; a token whose only glue is punctuation
    // (`<*>!`), where the punctuation is structure rather than a word; and a token
    // with no variable at all. Everything else — `abc<*>`, `<*>word`, `<*>.<*>` —
    // is a word glued to its value and collapses to `<*>`.
    return template.replace(/\S+/g, (token) => {
      const placeholders = token.match(/<\*>/g)?.length ?? 0;
      if (placeholders === 0) return token;
      const glued = token.replace(/<\*>/g, '');
      // A token made only of variables belongs to consecutive-variable consolidation,
      // which reports it as `CV`; taking it here would silently re-attribute the rule.
      if (glued.length === 0) return token;
      // Two variables joined by a separator are one value under two spellings.
      if (placeholders >= 2) return '<*>';
      // One variable with a word glued to it is a value with its own text.
      return /[\w.]/.test(glued) ? '<*>' : token;
    });
  }

  /** CV: consecutive variables and space-padded variables. */
  private static applyConsecutiveVariableConsolidation(template: string): string {
    let result = template;
    // <*> <*> → <*> (adjacent with space)
    result = result.replace(/<\*> <\*>/g, '<*>');
    // <*><*> → <*> (no space)
    while (/<\*><\*>/.test(result)) {
      result = result.replace(/<\*><\*>/g, '<*>');
    }
    // " <*> " → " <*> " (trim spaces around single variables in quotes)
    result = result.replace(/" <\*> "/g, ' <*> ');
    result = result.replace(/' <\*> '/g, ' <*> ');
    // <*> KB/MB/GB/TB → <*>
    result = result.replace(/<\*> [KMGTP]B\b/g, '<*>');
    return result;
  }

  // ── Type classification rules ──

  static typeIps(template: string): string {
    return template.replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, '<IP>');
  }

  static typePaths(template: string): string {
    return template.replace(/[/\\][\w.\-/\\]*/g, (match) => {
      return match.length > 1 ? '<PATH>' : match;
    });
  }

  static typeUuids(template: string): string {
    return template.replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      '<UUID>',
    );
  }

  static typeEmails(template: string): string {
    return template.replace(/\b[\w.-]+@[\w.-]+\.\w+\b/g, '<EMAIL>');
  }

  static typeHostnames(template: string): string {
    return template.replace(/\b[\w.-]+\.[a-z]{2,}\b(?!@)/gi, (match) => {
      return /^\d/.test(match) ? match : '<HOSTNAME>';
    });
  }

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
