import type { LogTemplate } from '../pipeline/types.js';

/**
 * RAG-based template retriever using Jaccard similarity.
 * Alternative to Trie-based AdaptiveTemplateCache.
 *
 * Inspired by OpenLogParser's Jaccard-based RAG selection.
 *
 * Suitable when semantic token overlap matters more than prefix matching.
 * Token-index prunes candidates before full similarity scoring.
 */
export class RagTemplateRetriever {
  private readonly templates = new Map<string, LogTemplate>();
  private readonly tokenIndex = new Map<string, Set<string>>();
  private templateList: LogTemplate[] = [];

  /**
   * Add or replace a template.
   *
   * Replacing matters: the registry re-registers a cluster id when its template is
   * refined, and the refined template has different tokens. Returning early on a
   * known id left the token index describing the *old* token list while
   * `templates` held the new one, and the next removal walked tokens that had
   * never been indexed and dereferenced a missing set. That is a crash on the
   * review path, i.e. exactly where refinement happens.
   */
  addTemplate(template: LogTemplate): void {
    if (this.templates.has(template.id)) this.removeTemplate(template.id);
    this.templates.set(template.id, template);
    this.templateList.push(template);
    for (const token of template.tokens) {
      if (!this.tokenIndex.has(token)) {
        this.tokenIndex.set(token, new Set());
      }
      this.tokenIndex.get(token)!.add(template.id);
    }
  }

  /** Drop every template and its index entries. */
  clear(): void {
    this.templates.clear();
    this.tokenIndex.clear();
    this.templateList = [];
  }

  /**
   * Remove a template from every index.
   *
   * Registries replace a template when its cluster is refined; without removal
   * the retriever would keep scoring stale near-duplicates and slowly leak.
   */
  removeTemplate(id: string): boolean {
    const template = this.templates.get(id);
    if (!template) return false;
    this.templates.delete(id);
    this.templateList = this.templateList.filter((entry) => entry.id !== id);
    // Deduplicate: a template may repeat a literal (`Node card VPD ... VPD ...`),
    // and the index holds one set per token. Iterating the raw list deleted the
    // set on the first occurrence and dereferenced nothing on the second, which
    // crashed every refinement of such a cluster.
    for (const token of new Set(template.tokens)) {
      // Every stored template was indexed by {@link addTemplate}, which replaces
      // rather than ignores a known id, so the entry is present.
      const ids = this.tokenIndex.get(token)!;
      ids.delete(id);
      if (ids.size === 0) this.tokenIndex.delete(token);
    }
    return true;
  }

  findSimilar(logTokens: readonly string[], threshold: number = 0.5): LogTemplate | null {
    let bestScore = 0;
    let bestTemplate: LogTemplate | null = null;
    const candidates = this.getCandidates(logTokens);

    for (const template of candidates) {
      const score = this.jaccardSimilarity(logTokens, template.tokens);
      if (score > bestScore) {
        bestScore = score;
        bestTemplate = template;
      }
    }
    return bestScore >= threshold ? bestTemplate : null;
  }

  findTopK(logTokens: readonly string[], k: number): LogTemplate[] {
    return this.rankBy(logTokens, k, false);
  }

  /**
   * Rank candidates by overlap of **literal** tokens only.
   *
   * Placeholders are shared by almost every template, so including them in the
   * similarity makes unrelated templates look 80% alike. For deciding whether
   * two templates describe the same event, only static text carries signal.
   */
  findTopKLiteral(logTokens: readonly string[], k: number): LogTemplate[] {
    return this.rankBy(logTokens, k, true);
  }

  private rankBy(logTokens: readonly string[], k: number, literalOnly: boolean): LogTemplate[] {
    const scored = this.templateList
      .map((t) => ({
        template: t,
        score: literalOnly
          ? this.literalJaccard(logTokens, t.tokens)
          : this.jaccardSimilarity(logTokens, t.tokens),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
    return scored.map((s) => s.template);
  }

  /** Jaccard over non-placeholder tokens. */
  literalJaccard(a: readonly string[], b: readonly string[]): number {
    const literals = (tokens: readonly string[]): Set<string> => {
      const set = new Set<string>();
      for (const token of tokens) {
        const isPlaceholder = token.length > 2 && token.startsWith('<') && token.endsWith('>');
        if (!isPlaceholder) set.add(token);
      }
      return set;
    };

    const setA = literals(a);
    const setB = literals(b);
    if (setA.size === 0 && setB.size === 0) return 1;
    let intersection = 0;
    for (const token of setA) {
      if (setB.has(token)) intersection++;
    }
    // Both-empty is handled above, so the union is never zero here.
    const union = setA.size + setB.size - intersection;
    return intersection / union;
  }

  get templateCount(): number {
    return this.templates.size;
  }

  private getCandidates(logTokens: readonly string[]): LogTemplate[] {
    const candidateIds = new Set<string>();
    for (const token of logTokens) {
      const ids = this.tokenIndex.get(token);
      if (ids) for (const id of ids) candidateIds.add(id);
    }
    if (candidateIds.size === 0) return this.templateList;
    return [...candidateIds].map((id) => this.templates.get(id)!).filter(Boolean);
  }

  jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
    const setA = new Set(a);
    const setB = new Set(b);
    let intersection = 0;
    for (const token of setA) {
      if (setB.has(token)) intersection++;
    }
    const union = setA.size + setB.size - intersection;
    return union === 0 ? 1 : intersection / union;
  }
}
