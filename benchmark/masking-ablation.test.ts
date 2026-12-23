import { describe, expect, it } from 'vitest';

import { ENHANCED_MASKING_INSTRUCTIONS } from '@agentix-e/log-parser-core';

import {
  assignShard,
  buildVariants,
  mergeShardResults,
  parseArgs,
  selectVariants,
  type Variant,
  type VariantResult,
} from './masking-ablation.js';

function result(dataset: string, variant: string): VariantResult {
  return {
    dataset,
    variant,
    metrics: {
      ga: 1,
      fga: 1,
      pa: 1,
      pta: 1,
      rta: 1,
      fta: 1,
      accurateEvents: 0,
      accurateTemplates: 0,
      correctParsedTemplates: 0,
      totalLines: 0,
      groundTruthTemplates: 0,
      parsedTemplates: 0,
    },
  };
}

describe('masking ablation sharding', () => {
  it('assigns every task to exactly one shard and balances round-robin', () => {
    const tasks = Array.from({ length: 10 }, (_, index) => index);
    const shards = Array.from({ length: 4 }, (_, index) => assignShard(tasks, index, 4));
    expect(shards.map((shard) => shard.length)).toEqual([3, 3, 2, 2]);
    expect(shards.flat().sort((a, b) => a - b)).toEqual(tasks);
    for (const shard of shards) expect(new Set(shard).size).toBe(shard.length);
  });

  it('rejects a shard index outside the shard count', () => {
    expect(() => assignShard([1, 2], 2, 2)).toThrow(/outside/);
    expect(() => assignShard([1, 2], 0, 0)).toThrow(/shard count/);
  });

  it('merges shard results back into the canonical corpus-major order', () => {
    const corpora = ['HDFS', 'Spark'];
    const variants: Variant[] = [
      { id: 'full', instructions: undefined },
      { id: 'none', instructions: [] },
    ];
    const sequential = [
      result('HDFS', 'full'),
      result('HDFS', 'none'),
      result('Spark', 'full'),
      result('Spark', 'none'),
    ];
    const shards = [
      [result('HDFS', 'full'), result('Spark', 'full')],
      [result('HDFS', 'none'), result('Spark', 'none')],
    ];
    expect(mergeShardResults(corpora, variants, shards)).toEqual(sequential);
  });

  it('refuses a merge with a duplicate or a missing task', () => {
    const corpora = ['HDFS'];
    const variants: Variant[] = [{ id: 'full', instructions: undefined }];
    expect(() =>
      mergeShardResults(corpora, variants, [[result('HDFS', 'full')], [result('HDFS', 'full')]]),
    ).toThrow(/duplicate/);
    expect(() => mergeShardResults(corpora, variants, [[]])).toThrow(/missing/);
    expect(() =>
      mergeShardResults(corpora, variants, [[result('HDFS', 'full'), result('Spark', 'full')]]),
    ).toThrow(/unexpected/);
  });
});

describe('masking ablation arguments', () => {
  const variants = buildVariants();

  it('builds the full chain, the order variant, one removal per mask name and none', () => {
    expect(variants[0]?.id).toBe('full');
    expect(variants.at(-1)?.id).toBe('none');
    expect(variants.some((variant) => variant.id === '-PATH')).toBe(true);
    expect(variants.some((variant) => variant.id === 'order:ip-before-path')).toBe(true);
    // Mask names repeat along the chain (`URI` appears on dozens of instructions);
    // a removal variant drops the whole name, so each name is measured once.
    const ids = variants.map((variant) => variant.id);
    expect(new Set(ids).size).toBe(ids.length);
    const names = new Set(ENHANCED_MASKING_INSTRUCTIONS.map((rule) => rule.maskName));
    expect(ids.filter((id) => id.startsWith('-')).length).toBe(names.size);
  });

  it('defaults to every variant and sequential execution', () => {
    const args = parseArgs([]);
    expect(args.only).toEqual([]);
    expect(args.shardIndex).toBeUndefined();
    expect(args.shardCount).toBe(1);
    expect(args.workers).toBe(0);
    expect(selectVariants(variants, args.only)).toEqual(variants);
  });

  it('selects only the named variants and refuses an unknown id', () => {
    expect(selectVariants(variants, ['none', 'full']).map((v) => v.id)).toEqual(['full', 'none']);
    expect(() => selectVariants(variants, ['missing'])).toThrow(/unknown variant/);
  });

  it('parses numeric shard arguments and refuses non-integers', () => {
    const args = parseArgs(['--workers', '4', '--shard-index', '1', '--shard-count', '2']);
    expect(args.workers).toBe(4);
    expect(args.shardIndex).toBe(1);
    expect(args.shardCount).toBe(2);
    expect(() => parseArgs(['--workers', 'many'])).toThrow(/integer/);
  });
});
