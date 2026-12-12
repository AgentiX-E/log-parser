import { it } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { deriveUnisonTemplate, estimateUsage } from '../support/referenceProvider.js';

class P {
  readonly modelId = 'x';
  readonly supportsBatching = true as const;
  async extractTemplate(s: readonly string[]) {
    const t = deriveUnisonTemplate(s);
    console.log('SINGLE', JSON.stringify(s), '->', t);
    return { template: t, variables: [], confidence: 0.9, usage: estimateUsage(s) };
  }
  async extractTemplateBatches(
    g: readonly (readonly string[])[],
    o?: { currentTemplates?: readonly string[] },
  ) {
    console.log('BATCH', g.length, 'hints', JSON.stringify(o?.currentTemplates));
    return {
      templates: g.map((s, i) => ({
        template: o?.currentTemplates?.[i] ?? deriveUnisonTemplate(s),
        variables: [],
        confidence: 0.9,
      })),
      usage: { promptTokens: 10, completionTokens: 2 },
    };
  }
}

it('dbg6', async () => {
  const p = new P();
  const pl = new LogParserPipeline({ llmProvider: p as never });
  pl.parseBatch(Array.from({ length: 6 }, () => 'user root logged in'));
  console.log(
    'after parse',
    JSON.stringify(pl.drain.miner.drain.idToCluster.get(1)?.getTemplate()),
  );
  await pl.flush();
  console.log(
    'after flush',
    JSON.stringify(pl.drain.miner.drain.idToCluster.get(1)?.getTemplate()),
  );
});
