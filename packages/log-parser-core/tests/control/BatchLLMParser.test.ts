/**
 * Batch extraction engine.
 *
 * Three properties matter for cost and quality:
 *  1. Groups are packed, so N groups do not cost N system prompts.
 *  2. Every group still gets an answer, even when a batch call fails.
 *  3. Self-reflection is only spent on groups whose template fails verification.
 */
import { describe, it, expect } from 'vitest';
import {
  BatchLLMParser,
  attributeUsage,
  estimateTokens,
  packGroups,
  type SampleGroup,
} from '../../src/control/BatchLLMParser.js';
import { TokenLedger } from '../../src/control/TokenLedger.js';
import {
  BatchEchoProvider,
  EmptyBatchProvider,
  FailingProvider,
  LongestCommonPrefixProvider,
  NarrowingBatchProvider,
  NonErrorRejectingProvider,
  SparseBatchProvider,
} from '../support/referenceProvider.js';
import type {
  IBatchLLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '../../src/llm/ILLMProvider.js';

const GROUP_A: SampleGroup = {
  partitionId: 0,
  samples: ['user alice login ok', 'user bob login ok', 'user carol login ok'],
};
const GROUP_B: SampleGroup = {
  partitionId: 1,
  samples: ['disk sda1 usage 81 pct', 'disk sda2 usage 12 pct'],
};
const GROUP_C: SampleGroup = {
  partitionId: 2,
  samples: ['disk sdb1 usage 99 pct', 'disk sdb2 usage 3 pct'],
};

describe('estimateTokens', () => {
  it('uses four characters per token', () => {
    expect(estimateTokens('12345678')).toBe(2);
    expect(estimateTokens('')).toBe(0);
  });
});

describe('packGroups', () => {
  it('packs under the group ceiling', () => {
    const packs = packGroups([GROUP_A, GROUP_B, GROUP_C], {
      maxGroupsPerCall: 2,
      maxEstimatedTokensPerCall: 10_000,
    });
    expect(packs.map((pack) => pack.length)).toEqual([2, 1]);
  });

  it('packs under the token ceiling', () => {
    const packs = packGroups([GROUP_A, GROUP_B], {
      maxGroupsPerCall: 10,
      maxEstimatedTokensPerCall: 1,
    });
    expect(packs.length).toBe(2);
  });

  it('never drops a group', () => {
    const groups = [GROUP_A, GROUP_B, GROUP_C];
    const packs = packGroups(groups, { maxGroupsPerCall: 1, maxEstimatedTokensPerCall: 1 });
    expect(packs.flat().length).toBe(groups.length);
  });

  it('returns no packs for no groups', () => {
    expect(packGroups([], { maxGroupsPerCall: 4, maxEstimatedTokensPerCall: 100 })).toEqual([]);
  });

  it('keeps an oversized single group in its own pack', () => {
    const huge: SampleGroup = { partitionId: 9, samples: ['x'.repeat(100_000)] };
    const packs = packGroups([huge, GROUP_A], {
      maxGroupsPerCall: 4,
      maxEstimatedTokensPerCall: 10,
    });
    expect(packs[0]!.map((g) => g.partitionId)).toEqual([9]);
  });
});

describe('BatchLLMParser', () => {
  it('uses one batch call for many groups when the provider supports it', async () => {
    const provider = new BatchEchoProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger, { maxGroupsPerCall: 8 });

    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B, GROUP_C]);

    expect(provider.batchSizes).toEqual([3]);
    expect(outcomes.map((o) => o.partitionId)).toEqual([0, 1, 2]);
    expect(outcomes.every((o) => o.batched)).toBe(true);
    expect(ledger.totals.calls).toBe(1);
  });

  it('falls back to per-group calls when the provider cannot batch', async () => {
    const provider = new LongestCommonPrefixProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger);

    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B]);

    expect(provider.calls.length).toBe(2);
    expect(outcomes.every((o) => o.batched)).toBe(false);
    expect(ledger.totals.calls).toBe(2);
  });

  it('uses single-group calls when the pack ceiling is 1', async () => {
    // Packing one group per call is indistinguishable from not batching, so the
    // engine must take the plain path rather than paying batch-bookkeeping.
    const provider = new BatchEchoProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger, { maxGroupsPerCall: 1 });
    await parser.parseGroups([GROUP_A, GROUP_B, GROUP_C]);
    expect(provider.batchSizes).toEqual([]);
    expect(provider.calls.length).toBe(3);
    expect(ledger.totals.calls).toBe(3);
  });

  it('derives the correct template for a homogeneous group', async () => {
    const provider = new LongestCommonPrefixProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger());
    const [outcome] = await parser.parseGroups([GROUP_A]);
    expect(outcome!.template).toBe('user <*> login ok');
    expect(outcome!.coverage).toBe(1);
  });

  it('returns one outcome per group in input order', async () => {
    const provider = new LongestCommonPrefixProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger());
    const outcomes = await parser.parseGroups([GROUP_C, GROUP_A, GROUP_B]);
    expect(outcomes.map((o) => o.partitionId)).toEqual([2, 0, 1]);
  });

  it('returns an empty list for no groups', async () => {
    const parser = new BatchLLMParser(new LongestCommonPrefixProvider(), new TokenLedger());
    expect(await parser.parseGroups([])).toEqual([]);
  });

  it('contains a provider failure and retries the pack group by group', async () => {
    const provider = new LongestCommonPrefixProvider({ failOnCall: [0] });
    const parser = new BatchLLMParser(provider, new TokenLedger());

    const outcomes = await parser.parseGroups([GROUP_A]);

    expect(outcomes.length).toBe(1);
    expect(outcomes[0]!.error).toContain('simulated failure');
  });

  it('records an error outcome when every attempt fails', async () => {
    const provider = new FailingProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger());
    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B]);
    expect(outcomes.every((o) => o.error === 'provider unavailable')).toBe(true);
  });

  it('attributes batch usage proportionally to group size', async () => {
    const provider = new BatchEchoProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger);
    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B]);

    const total = ledger.totals.totalTokens;
    const attributed = outcomes.reduce((sum, o) => sum + o.promptTokens + o.completionTokens, 0);
    expect(attributed).toBeCloseTo(total, 6);
    // The three-line group carries more weight than the two-line group.
    expect(outcomes[0]!.promptTokens).toBeGreaterThan(outcomes[1]!.promptTokens);
  });

  it('reflects only on groups that fail verification', async () => {
    // Group A's unison template covers every sample, so no reflection happens.
    const provider = new LongestCommonPrefixProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger());
    const [outcome] = await parser.parseGroups([GROUP_A]);
    expect(outcome!.calls).toBe(1);
  });

  it('spends reflection budget on an uncovered group and reports the cost', async () => {
    // Sample count 3 but the third sample has an extra token: unison produces a
    // template that cannot cover it, forcing reflection rounds.
    const ragged: SampleGroup = {
      partitionId: 5,
      samples: ['node up', 'node up', 'node up extra'],
    };
    const provider = new LongestCommonPrefixProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger, {
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    expect(outcome!.calls).toBeGreaterThan(1);
    expect(outcome!.calls).toBeLessThanOrEqual(1 + 2);
    expect(ledger.totals.calls).toBe(outcome!.calls);
  });

  it('can disable self-reflection for ablation', async () => {
    const ragged: SampleGroup = { partitionId: 6, samples: ['node up', 'node up extra'] };
    const provider = new LongestCommonPrefixProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger(), {
      disableSelfReflection: true,
    });
    const [outcome] = await parser.parseGroups([ragged]);
    expect(outcome!.calls).toBe(1);
  });

  it('never exceeds the configured reflection budget', async () => {
    const impossible: SampleGroup = {
      partitionId: 7,
      samples: ['a b c', 'd e f', 'g h i'],
    };
    const provider = new LongestCommonPrefixProvider();
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(provider, ledger, { selfReflectionIterations: 3 });
    await parser.parseGroups([impossible]);
    expect(ledger.totals.calls).toBeLessThanOrEqual(3);
  });

  it('handles an empty group without calling the provider', async () => {
    const provider = new LongestCommonPrefixProvider();
    const parser = new BatchLLMParser(provider, new TokenLedger());
    const [outcome] = await parser.parseGroups([{ partitionId: 0, samples: [] }]);
    expect(outcome!.template).toBe('');
    expect(outcome!.coverage).toBe(0);
  });
});

describe('degraded provider responses', () => {
  it('leaves groups empty when the batch answers for fewer of them', async () => {
    const parser = new BatchLLMParser(new SparseBatchProvider(), new TokenLedger(100), {
      maxGroupsPerCall: 8,
      disableSelfReflection: true,
    });

    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B, GROUP_C], {
      batchId: 'sparse',
      modelId: 'reference/sparse',
    });

    expect(outcomes).toHaveLength(3);
    expect(outcomes[0]!.template).toBe('user <*> login ok');
    expect(outcomes[1]).toMatchObject({ template: '', variables: [], confidence: 0 });
    expect(outcomes[1]!.coverage).toBe(0);
  });

  it('records an empty outcome when the batch returns no templates', async () => {
    const ledger = new TokenLedger(100);
    const parser = new BatchLLMParser(new EmptyBatchProvider(), ledger, {
      maxGroupsPerCall: 8,
      disableSelfReflection: true,
    });

    // Two groups are needed to take the batched path at all.
    const outcomes = await parser.parseGroups([GROUP_A, GROUP_B], {
      batchId: 'empty',
      modelId: 'reference/empty',
    });

    expect(outcomes.map((outcome) => outcome.template)).toEqual(['', '']);
    expect(ledger.totals.calls).toBe(1);
  });

  it('treats a missing usage block as zero tokens instead of failing', async () => {
    const ledger = new TokenLedger(100);
    const parser = new BatchLLMParser(new SparseBatchProvider(), ledger, {
      maxGroupsPerCall: 8,
      disableSelfReflection: true,
    });

    await parser.parseGroups([GROUP_A, GROUP_B], { batchId: 'b', modelId: 'm' });

    expect(ledger.totals.promptTokens).toBe(0);
    expect(ledger.totals.completionTokens).toBe(0);
  });

  it('stringifies a non-Error rejection', async () => {
    const parser = new BatchLLMParser(new NonErrorRejectingProvider(), new TokenLedger(100), {});
    const outcomes = await parser.parseGroups([GROUP_A], { batchId: 'b', modelId: 'm' });

    expect(outcomes[0]!.template).toBe('');
    expect(outcomes[0]!.error).toContain('502');
  });
});

describe('usage attribution with empty samples', () => {
  it('splits usage evenly when every sample is empty', () => {
    const groups: SampleGroup[] = [
      { partitionId: 0, samples: [''] },
      { partitionId: 1, samples: [''] },
    ];
    const shares = attributeUsage(groups, 10, 4);
    expect(shares).toEqual([
      { promptTokens: 5, completionTokens: 2 },
      { promptTokens: 5, completionTokens: 2 },
    ]);
  });
});

describe('per-group path', () => {
  it('records an empty outcome when a single-group provider returns nothing', async () => {
    class BlankProvider {
      readonly modelId = 'reference/blank';
      async extractTemplate(): Promise<{ template: string; variables: []; confidence: number }> {
        return { template: '', variables: [], confidence: 0 };
      }
    }

    const ledger = new TokenLedger(10);
    const parser = new BatchLLMParser(new BlankProvider() as never, ledger, {
      disableSelfReflection: true,
    });
    const outcomes = await parser.parseGroups([GROUP_A], { batchId: 'b', modelId: 'm' });

    expect(outcomes[0]!.template).toBe('');
    expect(ledger.totals.calls).toBe(1);
  });
});

describe('reflection monotonicity', () => {
  it('refuses a repair that narrows the template', async () => {
    // Unison gives `user <*> login`, which covers one of the two samples. The
    // provider's repair replaces it with the literal second line: same coverage,
    // fewer placeholders. Accepting that is how a template becomes a log line.
    const ragged: SampleGroup = {
      partitionId: 8,
      samples: ['user alice login', 'user bob login failed'],
    };
    const parser = new BatchLLMParser(new NarrowingBatchProvider(), new TokenLedger(), {
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    // The repair round really ran; otherwise this test would pass by not
    // exercising the acceptance rule at all.
    expect(outcome!.calls).toBeGreaterThan(1);
    expect(outcome!.template).toBe('user <*> login');
    expect(outcome!.coverage).toBeCloseTo(0.5, 6);
  });
});

/**
 * A dedicated reflection provider (LibreLog RQ6: a larger model only for the
 * repair rounds) is a first-class capability. The primary model extracts; the
 * reflection model repairs only groups that fail verification, so a stronger
 * and more expensive model is spent on the residuals instead of all traffic.
 */
describe('dedicated reflection provider', () => {
  const ragged: SampleGroup = {
    partitionId: 20,
    samples: ['node up', 'node up', 'node up extra'],
  };

  it('calls the reflection provider, not the primary, for repair rounds', async () => {
    // Both providers use the real unison algorithm; only their identities differ.
    const primary = new LongestCommonPrefixProvider({ modelId: 'reference/primary' });
    const reflector = new LongestCommonPrefixProvider({ modelId: 'reference/reflector' });
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(primary, ledger, {
      reflectionProvider: reflector,
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    // The ragged template fails verification so reflection must run.
    expect(outcome!.calls).toBeGreaterThan(1);
    // The primary produced the first pass; the reflector produced the repairs.
    expect(primary.calls.length).toBe(1);
    expect(reflector.calls.length).toBeGreaterThan(0);
  });

  it('attributes reflection tokens to the reflection provider in the ledger', async () => {
    const primary = new LongestCommonPrefixProvider({ modelId: 'reference/primary' });
    const reflector = new LongestCommonPrefixProvider({ modelId: 'reference/reflector' });
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(primary, ledger, {
      reflectionProvider: reflector,
      selfReflectionIterations: 2,
    });

    await parser.parseGroups([ragged]);
    const byModel = ledger.totals.byModel;
    expect(byModel.has('reference/primary')).toBe(true);
    expect(byModel.has('reference/reflector')).toBe(true);
    // A reflection record exists under the reflector's identity, not the primary's.
    const reflectorRecords = ledger.entries.filter((e) => e.modelId === 'reference/reflector');
    expect(reflectorRecords.length).toBeGreaterThan(0);
    expect(reflectorRecords.every((e) => e.tier === 'loose')).toBe(true);
  });

  it('reuses the primary provider by default, preserving existing behaviour', async () => {
    const primary = new LongestCommonPrefixProvider({ modelId: 'reference/primary' });
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(primary, ledger, { selfReflectionIterations: 2 });

    await parser.parseGroups([ragged]);
    // Without a dedicated reflector, all calls carry the primary identity.
    expect([...ledger.totals.byModel.keys()]).toEqual(['reference/primary']);
  });

  it('uses the reflection provider on the batched repair path too', async () => {
    const primary = new BatchEchoProvider({ modelId: 'reference/primary' });
    const reflector = new BatchEchoProvider({ modelId: 'reference/reflector' });
    const ledger = new TokenLedger();
    const parser = new BatchLLMParser(primary, ledger, {
      reflectionProvider: reflector,
      selfReflectionIterations: 2,
    });

    await parser.parseGroups([ragged]);
    const reflectorRecords = ledger.entries.filter((e) => e.modelId === 'reference/reflector');
    expect(reflectorRecords.length).toBeGreaterThan(0);
  });
});

/**
 * A non-batching provider whose repair answer specialises the template to one
 * sample. It is the single-group twin of {@link NarrowingBatchProvider}.
 */
class NarrowingSingleProvider extends LongestCommonPrefixProvider {
  override async extractTemplate(logSamples: readonly string[]): Promise<LlmTemplateResult> {
    const callIndex = this.calls.length;
    const result = await super.extractTemplate(logSamples);
    if (callIndex === 0) return result;
    return {
      template: logSamples[logSamples.length - 1] ?? '',
      variables: [{ position: 1, value: 'bob', category: 'GENERIC' }],
      confidence: 0.99,
      usage: result.usage,
    };
  }
}

/** A batch provider whose repair round fails, leaving the first pass intact. */
class FailingReflectionBatchProvider
  extends LongestCommonPrefixProvider
  implements IBatchLLMProvider
{
  readonly supportsBatching = true as const;

  async extractTemplateBatches(): Promise<LlmBatchExtractionResult> {
    throw new Error('reflection gateway unavailable');
  }
}

describe('reflection provider failure containment', () => {
  const ragged: SampleGroup = {
    partitionId: 30,
    samples: ['user alice login', 'user bob login failed'],
  };

  it('keeps the first-pass outcome when the single-group repair call fails', async () => {
    const provider = new LongestCommonPrefixProvider({ failOnCall: [1] });
    const parser = new BatchLLMParser(provider, new TokenLedger(), {
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    expect(outcome!.template).toBe('user <*> login');
    expect(outcome!.coverage).toBeCloseTo(0.5, 6);
    expect(outcome!.error).toContain('simulated failure');
  });

  it('keeps the first-pass outcome when the batched repair call fails', async () => {
    const primary = new BatchEchoProvider({ modelId: 'reference/primary' });
    const reflector = new FailingReflectionBatchProvider({ modelId: 'reference/reflector' });
    const parser = new BatchLLMParser(primary, new TokenLedger(), {
      reflectionProvider: reflector,
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    expect(outcome!.template).toBe('user <*> login');
    expect(outcome!.error).toContain('reflection gateway unavailable');
  });

  it('refuses a single-group repair that narrows and keeps the current variables', async () => {
    const parser = new BatchLLMParser(new NarrowingSingleProvider(), new TokenLedger(), {
      selfReflectionIterations: 2,
    });

    const [outcome] = await parser.parseGroups([ragged]);
    expect(outcome!.calls).toBeGreaterThan(1);
    expect(outcome!.template).toBe('user <*> login');
    expect(outcome!.variables.map((variable) => variable.position)).toEqual([1]);
  });
});
