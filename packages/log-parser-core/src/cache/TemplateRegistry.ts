/**
 * Template memory: the authoritative store of templates the engine has learned.
 *
 * Three data structures used to compete for this job: the Drain prefix tree, the
 * trie-based `AdaptiveTemplateCache`, and an unused `RagTemplateRetriever`. The
 * pipeline now has exactly one authority — this registry — and the Drain tree is
 * kept as a fast grouping index that is *written through* on every new template.
 *
 * Why a registry on top of Drain rather than instead of it:
 *
 * - Drain's match requires an exact token-shape match after masking, so a log
 *   whose only difference is a placeholder *type* creates a brand-new cluster
 *   (template explosion on rare events). The registry can recognise that case
 *   through its loose tier and avoid a pointless LLM call.
 * - LILAC's central insight is that templates must be *refinable*: when a new
 *   group is highly similar to a known template, the right move is to generalise
 *   the existing template instead of inserting a near-duplicate. A prefix tree
 *   cannot express that.
 * - Aggregation needs a stable identity per event type. `abstractTemplate` gives
 *   one that survives placeholder-type refinements.
 *
 * Lookup is bucketed by token count and first literal token, so the loose tier
 * costs O(candidates in bucket) rather than O(all templates).
 */

import { TemplateRegex } from '../templating/TemplateRegex.js';
import { RunTemplate, hasRunToken } from '../templating/RunTemplate.js';
import { toAbstractTemplate, tokenizeTemplate } from '../templating/TemplateCanonicalizer.js';
import {
  DEFAULT_PLACEHOLDER_LEXICON,
  type PlaceholderLexicon,
} from '../templating/PlaceholderLexicon.js';
import { RagTemplateRetriever } from '../cache/RagTemplateRetriever.js';

/** A template known to the engine. */
export interface RegisteredTemplate {
  /** Registry-internal id (stable, monotonically assigned). */
  readonly id: string;
  /** Drain cluster id the template is written through to. */
  readonly clusterId: number;
  /** Typed template as produced by the LLM or refiner. */
  readonly typedTemplate: string;
  /** Abstract `<*>` template used for identity and scoring. */
  readonly abstractTemplate: string;
  /** Token count of the abstract template. */
  readonly tokenCount: number;
  /** Number of times the template was matched. */
  hits: number;
}

/** Outcome of a LILAC-style refine decision. */
export type RefineDecision =
  { readonly action: 'insert' } | { readonly action: 'merge'; readonly target: RegisteredTemplate };

/** Options for {@link TemplateRegistry}. */
export interface TemplateRegistryOptions {
  /** Jaccard threshold above which a candidate is merged into a known template. */
  readonly mergeThreshold?: number;
  /** Maximum candidates inspected per bucket during lookup. */
  readonly maxCandidates?: number;
  /**
   * Placeholder vocabulary of the data plane that writes into this registry.
   *
   * Defaults to the built-in one. A pipeline with a custom masking chain must pass
   * the lexicon derived from that chain, or its typed placeholders are stored as
   * literal text and lookups miss.
   */
  readonly lexicon?: PlaceholderLexicon;
  /**
   * Tokenizer used to compare a line with a template, and to take the token count
   * that keys the lookup buckets.
   *
   * Defaults to whitespace splitting. It must be the data plane's tokenizer: with
   * extra delimiters (`a,b` → `a` `b`) a whitespace count never equals the
   * template's token count, so every lookup landed in a bucket that does not exist.
   *
   * Pair it with {@link TemplateRegistryOptions.normalize}: the tokenizer decides
   * the count, the normaliser decides the text the compiled template is matched
   * against, and a delimiter-consuming tokenizer needs both.
   */
  readonly tokenize?: (text: string) => string[];
  /**
   * Text normalisation applied to a line before lookup.
   *
   * Defaults to identity. A pipeline passes the data plane's `normalize`, which
   * applies the preprocessor and re-spaces delimiters, so that a template built
   * from preprocessed text is compared with preprocessed text.
   */
  readonly normalize?: (text: string) => string;
}

/** An angle-bracketed run anywhere inside a token: `uid=<NUM>`, `<*>,`, `a<*>b`. */
const PLACEHOLDER_SPAN = /<[^<>\s]+>/;

/**
 * Index key: token count plus the first literal token when the template starts
 * with one. Templates whose first token carries a placeholder are indexed under
 * `*`.
 *
 * The whole token has to be literal, not merely start with one: `release:lock=<*>`
 * is the shape of a token whose value is unpredictable, so a line's first token there
 * is `release:lock=189667585` and a literal key would file the template somewhere no
 * lookup ever asks. Nothing is lost by widening — the bucket is a bound on work, and
 * the compiled template still decides.
 */
function bucketKey(tokens: readonly string[]): string {
  const first = tokens[0];
  return `${tokens.length}|${first !== undefined && !PLACEHOLDER_SPAN.test(first) ? first : '*'}`;
}

/** Registry of learned templates with three-tier lookup and refine support. */
export class TemplateRegistry {
  private readonly byId = new Map<string, RegisteredTemplate>();
  private readonly byClusterId = new Map<number, RegisteredTemplate>();
  private readonly buckets = new Map<string, Set<string>>();
  private readonly regexCache = new Map<string, TemplateRegex>();
  /**
   * How many live entries use each compiled regex.
   *
   * The cache is keyed by template text, and two clusters may legitimately hold
   * the same template: a review answer can converge two clusters, and a merge can
   * leave an alias behind. Dropping the regex when *one* of them is replaced
   * uncompiled a template the other still needed, and the next lookup
   * dereferenced `undefined` — the same failure shape as the retriever bug that
   * killed three systems on BGL. Refcounted, it cannot happen by construction.
   */
  private readonly regexUsers = new Map<string, number>();
  /**
   * Templates whose wildcard may cover a span (`<+>`), with their compiled matcher.
   *
   * They cannot live in the token-count buckets: a run template is deliberately narrower
   * than the lines it admits, so the count that keys a lookup is not the count the
   * template carries, and every lookup would miss. They are few — one per collapsed event
   * — so they are tried first, before the buckets, and bounded by the same candidate cap.
   */
  private readonly runEntries = new Map<
    number,
    { entry: RegisteredTemplate; compiled: RunTemplate }
  >();
  private readonly retriever = new RagTemplateRetriever();
  private readonly mergeThreshold: number;
  private readonly maxCandidates: number;
  private readonly lexicon: PlaceholderLexicon;
  private readonly tokenize: (text: string) => string[];
  private readonly normalize: (text: string) => string;
  private nextId = 1;
  private hits = 0;
  private lookups = 0;

  constructor(options: TemplateRegistryOptions = {}) {
    this.mergeThreshold = options.mergeThreshold ?? 0.75;
    this.maxCandidates = options.maxCandidates ?? 256;
    this.lexicon = options.lexicon ?? DEFAULT_PLACEHOLDER_LEXICON;
    this.tokenize = options.tokenize ?? tokenizeTemplate;
    this.normalize = options.normalize ?? ((text: string) => text);
  }

  /** Number of distinct templates. */
  get size(): number {
    return this.byId.size;
  }

  /** Share of lookups that ended in a match, in [0, 1]. */
  get hitRate(): number {
    return this.lookups === 0 ? 0 : this.hits / this.lookups;
  }

  /**
   * Hit counters as plain JSON. Restoring them keeps a restarted service's reported
   * hit rate continuous instead of resetting it to zero while its templates survive.
   */
  exportMetrics(): { readonly hits: number; readonly lookups: number } {
    return { hits: this.hits, lookups: this.lookups };
  }

  /** Restore counters from {@link exportMetrics}; invalid values are ignored. */
  importMetrics(value: unknown): void {
    if (typeof value !== 'object' || value === null) return;
    const record = value as { hits?: unknown; lookups?: unknown };
    const hits = record.hits;
    const lookups = record.lookups;
    if (!Number.isInteger(hits) || (hits as number) < 0) return;
    if (!Number.isInteger(lookups) || (lookups as number) < 0) return;
    if ((hits as number) > (lookups as number)) return;
    this.hits = hits as number;
    this.lookups = lookups as number;
  }

  /** All registered templates. */
  get templates(): readonly RegisteredTemplate[] {
    return [...this.byId.values()];
  }

  /**
   * Register a template, replacing any existing entry for the same cluster.
   *
   * @returns The stored entry.
   */
  register(input: {
    readonly clusterId: number;
    readonly typedTemplate: string;
    readonly id?: string;
  }): RegisteredTemplate {
    const abstractTemplate = toAbstractTemplate(input.typedTemplate, { lexicon: this.lexicon });
    const tokens = this.tokenize(abstractTemplate);
    const id = input.id ?? `tpl-${this.nextId++}`;
    // A restored snapshot passes the ids it was saved with. Without advancing the
    // counter past them, the next fresh template reuses `tpl-1` and overwrites an
    // entry a live cluster still points at — the registry then answers with another
    // event's template.
    const generated = /^tpl-(\d+)$/.exec(id);
    if (generated !== null) {
      const next = Number(generated[1]) + 1;
      if (next > this.nextId) this.nextId = next;
    }

    const existing = this.byClusterId.get(input.clusterId);
    if (existing) this.removeEntry(existing);

    const entry: RegisteredTemplate = {
      id,
      clusterId: input.clusterId,
      typedTemplate: input.typedTemplate.trim().replace(/\s+/g, ' '),
      abstractTemplate,
      tokenCount: tokens.length,
      hits: 0,
    };

    this.byId.set(entry.id, entry);
    this.byClusterId.set(entry.clusterId, entry);

    // A run template is filed outside the buckets. See `runEntries`.
    if (hasRunToken(entry.typedTemplate)) {
      this.runEntries.set(entry.clusterId, {
        entry,
        compiled: new RunTemplate(entry.typedTemplate, { lexicon: this.lexicon }),
      });
      return entry;
    }

    const key = bucketKey(tokens);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new Set();
      this.buckets.set(key, bucket);
    }
    bucket.add(entry.id);

    this.retriever.addTemplate({
      id: entry.id,
      template: entry.abstractTemplate,
      tokens,
    });
    // Compile the *typed* template: the strict tier must validate placeholder
    // types, and the abstract form has thrown them away. Reuse the compiled
    // regex when another entry already holds this exact template.
    if (!this.regexCache.has(entry.typedTemplate)) {
      this.regexCache.set(
        entry.typedTemplate,
        new TemplateRegex(entry.typedTemplate, {
          lexicon: this.lexicon,
        }),
      );
    }
    this.regexUsers.set(entry.typedTemplate, (this.regexUsers.get(entry.typedTemplate) ?? 0) + 1);

    return entry;
  }

  /** Look up a template by cluster id. */
  getByClusterId(clusterId: number): RegisteredTemplate | undefined {
    return this.byClusterId.get(clusterId);
  }

  /**
   * Strict-tier lookup: structure and placeholder types both match.
   * Returns null when the registry is empty or no template matches.
   */
  matchStrict(log: string): RegisteredTemplate | null {
    return this.match(log, 'strict');
  }

  /**
   * Does the template registered for one cluster still match this line?
   *
   * The adoption path can install a template narrower than the data plane's own,
   * and a later line may widen the cluster back. Asking the entry's compiled matcher
   * is how the parser knows the template in memory no longer describes a member it
   * is about to report, without searching every template in the registry.
   */
  matchesRegistered(clusterId: number, log: string): boolean {
    const entry = this.byClusterId.get(clusterId);
    if (entry === undefined) return false;
    const text = this.normalize(log);
    const run = this.runEntries.get(clusterId);
    if (run !== undefined) return run.compiled.matches(text);
    const regex = this.regexCache.get(entry.typedTemplate);
    return regex !== undefined && regex.matchStrict(text);
  }

  /**
   * Loose-tier lookup: structure matches, at least one placeholder type does not.
   * Only consulted when the strict tier failed.
   */
  matchLoose(log: string): RegisteredTemplate | null {
    return this.match(log, 'loose');
  }

  private match(log: string, tier: 'strict' | 'loose'): RegisteredTemplate | null {
    this.lookups += 1;
    const text = this.normalize(log);

    // A run template is narrower than its lines, so it cannot be filed by token count.
    // It is tried first and it is only ever strict: `RunTemplate` validates each typed
    // placeholder against the token it covers, so there is no looser reading of it and
    // a loose lookup must not report one as a loose match.
    if (tier === 'strict') {
      for (const { entry, compiled } of this.runEntries.values()) {
        if (!compiled.matches(text)) continue;
        entry.hits += 1;
        this.hits += 1;
        return entry;
      }
    }

    const tokens = this.tokenize(text);
    const candidates = this.candidatesFor(tokens);

    for (const candidate of candidates) {
      const regex = this.regexCache.get(candidate.typedTemplate)!;
      const isStrict = regex.matchStrict(text);
      const isMatch = tier === 'strict' ? isStrict : regex.matchLoose(text) && !isStrict;
      if (isMatch) {
        candidate.hits += 1;
        this.hits += 1;
        return candidate;
      }
    }
    return null;
  }

  /**
   * Candidate templates for a log, most likely first.
   *
   * Exact bucket (token count + first literal) is tried first; the wildcard
   * bucket for the same token count second. Both are bounded.
   */
  private candidatesFor(tokens: readonly string[]): RegisteredTemplate[] {
    // `tokens` may be empty for a blank line; there is no bucket for that.
    const firstToken = tokens[0];
    const exact =
      firstToken === undefined ? undefined : this.buckets.get(`${tokens.length}|${firstToken}`);
    const wildcard = this.buckets.get(`${tokens.length}|*`);
    const ids: string[] = [];
    if (exact) ids.push(...exact);
    if (wildcard) ids.push(...wildcard);
    if (ids.length === 0) return [];

    const out: RegisteredTemplate[] = [];
    for (const id of ids.slice(0, this.maxCandidates)) {
      const entry = this.byId.get(id);
      if (entry) out.push(entry);
    }
    return out;
  }

  /**
   * LILAC-style decision: does this candidate belong to a known event, or is it a
   * new one?
   *
   * The answer is *membership*, not replacement text. A `merge` says the candidate
   * describes the same event as a registered template, so the caller aliases the
   * candidate onto that event id and installs **that event's existing template**.
   * It does not propose a new template, because the obvious one — the pointwise
   * union, with every disagreeing position widened to `<*>` — destroys the
   * evidence it claims to generalise:
   *
   * ```text
   * registered   Node <*> reported disk usage 85 pct    ← verified by the data plane
   * candidate    Node <*> reported disk usage <*> pct
   * union        Node <*> reported disk usage <*> pct    ← installed, now matches 90 pct
   * ```
   *
   * A union can only widen, and a wider template is indistinguishable from the
   * events it now also matches. Measured over 16 corpora, installing the union
   * cost 28.8pp of FTA on HDFS, where templates are near neighbours by
   * construction and the 0.75 Jaccard gate fires often.
   *
   * Membership is still decided conservatively — equal token counts and Jaccard at
   * or above the threshold — because a wrong merge aliases two events onto one id,
   * which is a smaller loss than rewriting a template but still a loss.
   */
  decide(candidateTemplate: string): RefineDecision {
    const candidateAbstract = toAbstractTemplate(candidateTemplate, { lexicon: this.lexicon });
    const candidateTokens = this.tokenize(candidateAbstract);
    if (candidateTokens.length === 0 || this.byId.size === 0) return { action: 'insert' };

    const similar = this.retriever.findTopKLiteral(candidateTokens, 3);
    for (const match of similar) {
      if (!match) continue;
      const target = this.byId.get(match.id);
      if (!target) continue;

      const targetTokens = this.tokenize(target.abstractTemplate);
      if (targetTokens.length !== candidateTokens.length) continue;

      const similarity = this.retriever.literalJaccard(candidateTokens, targetTokens);
      if (similarity < this.mergeThreshold) continue;

      return { action: 'merge', target };
    }

    return { action: 'insert' };
  }

  /** Remove every template (used by state reset and tests). */
  clear(): void {
    this.byId.clear();
    this.byClusterId.clear();
    this.buckets.clear();
    this.regexCache.clear();
    this.regexUsers.clear();
    this.runEntries.clear();
    this.retriever.clear();
    this.hits = 0;
    this.lookups = 0;
  }

  /**
   * Drop the template known for one cluster, leaving the rest of the registry alone.
   *
   * Used when the pipeline rewrites an event: a cluster that is now an alias of a merged
   * event must not keep answering with the template it had before the merge.
   */
  forget(clusterId: number): boolean {
    const entry = this.byClusterId.get(clusterId);
    if (entry === undefined) return false;
    this.removeEntry(entry);
    return true;
  }

  private removeEntry(entry: RegisteredTemplate): void {
    this.byId.delete(entry.id);
    this.byClusterId.delete(entry.clusterId);
    this.runEntries.delete(entry.clusterId);
    const tokens = this.tokenize(entry.abstractTemplate);
    const key = bucketKey(tokens);
    this.buckets.get(key)?.delete(entry.id);
    const users = (this.regexUsers.get(entry.typedTemplate) ?? 1) - 1;
    if (users <= 0) {
      this.regexUsers.delete(entry.typedTemplate);
      this.regexCache.delete(entry.typedTemplate);
    } else {
      this.regexUsers.set(entry.typedTemplate, users);
    }
    this.retriever.removeTemplate(entry.id);
  }
}
