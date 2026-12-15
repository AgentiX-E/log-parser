/**
 * Evidence-gated widening — the rule that decides when a model answer may
 * rewrite a template the data plane already committed to.
 *
 * The hybrid is only worth its tokens if it can recover a literal that should
 * have been a variable (`user root` → `user <*>`). Doing that means overwriting a
 * verified template, so the rewrite has to be licensed twice: it must still
 * account for every cluster it is written into, and it must not become compatible
 * with an event outside the merge. The first gate stops lines being forced under a
 * template that does not describe them; the second stops two events collapsing
 * into one.
 *
 * Measured over 16 Loghub-2.0 corpora, installing the union with neither gate cost
 * 28.8pp of FTA on HDFS (93.3% → 64.5%), where near-neighbour templates make the
 * 0.75 Jaccard gate fire on almost every batch.
 */
import { describe, expect, it } from 'vitest';

import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import type { ClusterEvidence } from '../../src/control/ClusterAdoption.js';
import type { RegisteredTemplate } from '../../src/cache/TemplateRegistry.js';
import { FailingProvider } from '../support/referenceProvider.js';

/** The private surface this test drives on purpose, with its real signature. */
interface Widenable {
  widenOntoEvent(
    target: RegisteredTemplate,
    candidate: string,
    evidence: readonly ClusterEvidence[],
    asked?: readonly number[],
    isValueLiteral?: (literal: string) => boolean,
  ): { template: string; targets: number[] } | undefined;
  drain: {
    retemplate(clusterId: number, tokens: readonly string[]): boolean;
    miner: { drain: { idToCluster: Map<number, { clusterId: number }> } };
  };
}

function registered(clusterId: number, typedTemplate: string): RegisteredTemplate {
  return {
    id: `t${clusterId}`,
    clusterId,
    typedTemplate,
    abstractTemplate: typedTemplate,
    tokenCount: typedTemplate.split(' ').length,
    hits: 0,
  };
}

/**
 * A pipeline with one Drain cluster per line, then explicit templates.
 *
 * `simTh` is pushed to 0.95 so the three lines stay three clusters; without that
 * they would be one cluster and the collision would be a self-collision.
 */
function pipelineWith(
  lines: readonly string[],
  templates: readonly string[],
): { pipeline: Widenable; ids: number[] } {
  const pipeline = new LogParserPipeline({
    llmProvider: new FailingProvider(),
    layers: { dataPlane: { drain: { simTh: 0.95 } } },
  });
  pipeline.parseBatch(lines);
  const drain = (pipeline as unknown as Widenable).drain;
  const ids = [...drain.miner.drain.idToCluster.keys()];
  expect(ids).toHaveLength(lines.length);

  for (const [index, template] of templates.entries()) {
    expect(drain.retemplate(ids[index]!, template.split(' '))).toBe(true);
  }
  // Cluster ids are Drain-assigned and not guaranteed to start at zero, so every
  // case below uses the ids the pipeline actually created.
  return { pipeline: pipeline as unknown as Widenable, ids };
}

describe('widenOntoEvent', () => {
  it('installs a widening that stays inside the events being merged', () => {
    // `admin` is a literal in the registered template and a variable in the
    // answer. That is exactly the correction a hybrid exists to make, and no other
    // cluster can be caught by it.
    const { pipeline, ids } = pipelineWith(
      ['user root logged in now', 'user alice logged in now'],
      ['user root logged in now', 'user alice logged in now'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'user root logged in now'),
      'user <*> logged in now',
      [{ clusterId: ids[1]!, members: ['user alice logged in now'] }],
    );

    expect(decision).toStrictEqual({ template: 'user <*> logged in now', targets: [ids[1]] });
  });

  it('refuses a widening that would also match a third event', () => {
    // Cluster 0 is a template, cluster 1 is the cluster the answer is for, and
    // cluster 2 is a different event that the widened shape would swallow. The
    // answer is right about its own evidence and wrong about the corpus, which is
    // the case a per-cluster check alone cannot see.
    const { pipeline, ids } = pipelineWith(
      ['start a done b', 'start z done w', 'start p done q'],
      ['start <*> done <*>', 'start z done w', 'start p done q'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'start <*> done <*>'),
      'start q done r',
      [{ clusterId: ids[1]!, members: ['start z done w'] }],
    );

    expect(decision).toBeUndefined();
  });

  it('refuses to alias an unchanged template when a sibling already matches it', () => {
    // The union equals the registered template, so nothing widens — but the write
    // still re-points cluster 1 at it, and cluster 2 matches as well. Treating
    // "no change" as harmless here is what let review collapse sibling events.
    const { pipeline, ids } = pipelineWith(
      ['start x done y', 'start z done w', 'start p done q'],
      ['start <*> done <*>', 'start z done w', 'start p done q'],
    );

    expect(
      pipeline.widenOntoEvent(registered(ids[0]!, 'start <*> done <*>'), 'start z done w', [
        { clusterId: ids[1]!, members: ['start z done w'] },
      ]),
    ).toBeUndefined();
  });

  it('refuses a candidate whose token count disagrees', () => {
    // The union is only meaningful position by position. Two different lengths are
    // two different events, not a refinement of one.
    const { pipeline, ids } = pipelineWith(
      ['user root logged in now', 'user alice logged in now'],
      ['user root logged in now', 'user alice logged in now'],
    );

    expect(
      pipeline.widenOntoEvent(
        registered(ids[0]!, 'user root logged in now'),
        'user <*> logged in',
        [{ clusterId: ids[1]!, members: ['user alice logged in now'] }],
      ),
    ).toBeUndefined();
  });

  it('refuses a widening the evidence does not support', () => {
    // The answer covers nothing in the partition it was asked about. Installing it
    // would force those lines under a template that does not describe them.
    const { pipeline, ids } = pipelineWith(
      ['user root logged in now', 'disk quota exceeded badly'],
      ['user root logged in now', 'disk quota exceeded badly'],
    );

    expect(
      pipeline.widenOntoEvent(
        registered(ids[0]!, 'user root logged in now'),
        'user <*> logged in now',
        [{ clusterId: ids[1]!, members: ['disk quota exceeded badly'] }],
      ),
    ).toBeUndefined();
  });

  it('refuses to erase a literal word the masking chain does not read as a value', () => {
    // A merge rewrites the registered template, not only the partition's clusters.
    // The literal gate must govern that rewrite too: an answer that replaces
    // `false` with a wildcard would silently erase the word from the event even
    // though no member of the partition held it as evidence.
    const { pipeline, ids } = pipelineWith(
      ['worker false logged in now', 'worker true logged in now'],
      ['worker false logged in now', 'worker true logged in now'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'worker false logged in now'),
      'worker <*> logged in now',
      [{ clusterId: ids[1]!, members: ['worker true logged in now'] }],
      [ids[1]!],
      (literal) => literal !== 'false',
    );

    expect(decision).toBeUndefined();
  });

  it('allows a merge to erase a literal the gate licenses', () => {
    const { pipeline, ids } = pipelineWith(
      ['worker 123 logged in now', 'worker abc logged in now'],
      ['worker 123 logged in now', 'worker abc logged in now'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'worker 123 logged in now'),
      'worker <*> logged in now',
      [{ clusterId: ids[1]!, members: ['worker abc logged in now'] }],
      [ids[1]!],
      (literal) => /\d/.test(literal),
    );

    expect(decision).toStrictEqual({
      template: 'worker <*> logged in now',
      targets: [ids[1]],
    });
  });

  it('reconciles a framed placeholder against the literal it generalises', () => {
    // `port:<*>` is a placeholder inside a token, not a whole-token placeholder.
    // Treating it as a conflicting literal made the merge irreconcilable and the
    // answer was dropped even though it widened only a licensed value.
    const { pipeline, ids } = pipelineWith(
      ['worker port:12345 now', 'worker port:abc now'],
      ['worker port:12345 now', 'worker port:abc now'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'worker port:12345 now'),
      'worker port:<*> now',
      [{ clusterId: ids[1]!, members: ['worker port:abc now'] }],
      [ids[1]!],
      (literal) => /\d/.test(literal),
    );

    expect(decision).toStrictEqual({
      template: 'worker port:<*> now',
      targets: [ids[1]],
    });
  });

  it('refuses a framed placeholder that erases a word the gate rejects', () => {
    const { pipeline, ids } = pipelineWith(
      ['worker overlap:false now', 'worker overlap:true now'],
      ['worker overlap:false now', 'worker overlap:true now'],
    );

    expect(
      pipeline.widenOntoEvent(
        registered(ids[0]!, 'worker overlap:false now'),
        'worker overlap:<*> now',
        [{ clusterId: ids[1]!, members: ['worker overlap:true now'] }],
        [ids[1]!],
        (literal) => /\d/.test(literal),
      ),
    ).toBeUndefined();
  });

  it('keeps a framed placeholder the candidate spells more narrowly', () => {
    const { pipeline, ids } = pipelineWith(
      ['worker port:12345 now', 'disk read 999 now'],
      ['worker port:<NUM> now', 'disk read <NUM> now'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'worker port:<NUM> now'),
      'worker port:12345 now',
      [{ clusterId: ids[1]!, members: ['worker port:67890 now'] }],
      [ids[1]!],
      (literal) => /\d/.test(literal),
    );

    expect(decision).toStrictEqual({
      template: 'worker port:<NUM> now',
      targets: [ids[1]],
    });
  });

  it('refuses two framed tokens with different literal frames', () => {
    const { pipeline, ids } = pipelineWith(
      ['worker port:12345 now', 'worker host:12345 now'],
      ['worker port:12345 now', 'worker host:12345 now'],
    );

    expect(
      pipeline.widenOntoEvent(
        registered(ids[0]!, 'worker port:12345 now'),
        'worker host:<*> now',
        [{ clusterId: ids[1]!, members: ['worker host:12345 now'] }],
        [ids[1]!],
        (literal) => /\d/.test(literal),
      ),
    ).toBeUndefined();
  });

  it('refuses a typed framed placeholder that does not match the literal it replaces', () => {
    // The generality order reads every placeholder as `\S+`, so `port:<NUM>` looked
    // like a widening of `port:a1` and the merge wrote a template whose strict
    // pattern denies the target's own line (`<NUM>` matches digits only).
    const { pipeline, ids } = pipelineWith(
      ['worker port:a1 now', 'worker port:12345 now'],
      ['worker port:a1 now', 'worker port:12345 now'],
    );

    expect(
      pipeline.widenOntoEvent(
        registered(ids[0]!, 'worker port:a1 now'),
        'worker port:<NUM> now',
        [{ clusterId: ids[1]!, members: ['worker port:12345 now'] }],
        [ids[1]!],
        (literal) => /\d/.test(literal),
      ),
    ).toBeUndefined();
  });

  it('keeps the more specific placeholder rather than flattening to <*>', () => {
    // `<NUM>` reconciles with `85` to `<NUM>`: the literal is covered, and the
    // result matches less than `<*>` would. Flattening every disagreement to `<*>`
    // is what made a refinement indistinguishable from its neighbours.
    // Two lines that differ only by masked numbers land in one Drain cluster, so
    // the second cluster here is a different event entirely; only cluster 0's
    // template is under test.
    const { pipeline, ids } = pipelineWith(
      ['node 12 usage 85 pct', 'disk 13 usage 90 pct'],
      ['node <NUM> usage 85 pct', 'disk <NUM> usage <NUM> pct'],
    );

    const decision = pipeline.widenOntoEvent(
      registered(ids[0]!, 'node <NUM> usage 85 pct'),
      'node <NUM> usage <NUM> pct',
      [{ clusterId: ids[1]!, members: ['node 14 usage 95 pct'] }],
    );

    expect(decision).toStrictEqual({ template: 'node <NUM> usage <NUM> pct', targets: [ids[1]] });
  });
});
