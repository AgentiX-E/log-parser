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
import {
  toAbstractTemplate,
  tokenizeTemplate,
  isPlaceholder,
} from '../templating/TemplateCanonicalizer.js';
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
}

/**
 * Index key: token count plus the first literal token when the template starts
 * with one. Templates starting with a placeholder are indexed under `*`.
 */
function bucketKey(tokens: readonly string[]): string {
  const first = tokens[0];
  const head = first !== undefined && !isPlaceholder(first) ? first : '*';
  return `${tokens.length}|${head}`;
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
  private readonly retriever = new RagTemplateRetriever();
  private readonly mergeThreshold: number;
  private readonly maxCandidates: number;
  private nextId = 1;
  private hits = 0;
  private lookups = 0;

  constructor(options: TemplateRegistryOptions = {}) {
    this.mergeThreshold = options.mergeThreshold ?? 0.75;
    this.maxCandidates = options.maxCandidates ?? 256;
  }

  /** Number of distinct templates. */
  get size(): number {
    return this.byId.size;
  }

  /** Share of lookups that ended in a match, in [0, 1]. */
  get hitRate(): number {
    return this.lookups === 0 ? 0 : this.hits / this.lookups;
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
    const abstractTemplate = toAbstractTemplate(input.typedTemplate);
    const tokens = tokenizeTemplate(abstractTemplate);
    const id = input.id ?? `tpl-${this.nextId++}`;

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
      this.regexCache.set(entry.typedTemplate, new TemplateRegex(entry.typedTemplate));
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
   * Loose-tier lookup: structure matches, at least one placeholder type does not.
   * Only consulted when the strict tier failed.
   */
  matchLoose(log: string): RegisteredTemplate | null {
    return this.match(log, 'loose');
  }

  private match(log: string, tier: 'strict' | 'loose'): RegisteredTemplate | null {
    this.lookups += 1;
    const tokenCount = log.trim().split(/\s+/).length;
    const candidates = this.candidatesFor(tokenCount, log);

    for (const candidate of candidates) {
      const regex = this.regexCache.get(candidate.typedTemplate)!;
      const isStrict = regex.matchStrict(log);
      const isMatch = tier === 'strict' ? isStrict : regex.matchLoose(log) && !isStrict;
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
  private candidatesFor(tokenCount: number, log: string): RegisteredTemplate[] {
    // `split` always yields at least one element, even for an empty string.
    const firstToken = log.trim().split(/\s+/)[0]!;
    const exact = this.buckets.get(`${tokenCount}|${firstToken}`);
    const wildcard = this.buckets.get(`${tokenCount}|*`);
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
    const candidateAbstract = toAbstractTemplate(candidateTemplate);
    const candidateTokens = tokenizeTemplate(candidateAbstract);
    if (candidateTokens.length === 0 || this.byId.size === 0) return { action: 'insert' };

    const similar = this.retriever.findTopKLiteral(candidateTokens, 3);
    for (const match of similar) {
      if (!match) continue;
      const target = this.byId.get(match.id);
      if (!target) continue;

      const targetTokens = tokenizeTemplate(target.abstractTemplate);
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
    this.hits = 0;
    this.lookups = 0;
  }

  private removeEntry(entry: RegisteredTemplate): void {
    this.byId.delete(entry.id);
    this.byClusterId.delete(entry.clusterId);
    const tokens = tokenizeTemplate(entry.abstractTemplate);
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
