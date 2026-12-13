import { boundOfLine, classifyDivergence } from '@agentix-e/log-parser-core';
import { loadCorpora, selectSpecs } from './corpora.js';
import { buildSystems } from './systems.js';

async function main(): Promise<void> {
  const [system] = buildSystems(['engine']);
  const corpora = await loadCorpora(selectSpecs('all'), { cacheDir: '.cache/loghub' });
  const kinds: Record<string, number> = { shape: 0, 'over-mask': 0, 'under-mask': 0, literal: 0 };
  const unreachable: Record<string, number> = { shape: 0, 'over-mask': 0, 'under-mask': 0, literal: 0 };
  for (const corpus of corpora) {
    const parsed = await system!.run(corpus);
    for (let i = 0; i < corpus.lines.length; i += 1) {
      const o = corpus.oracle[i]!;
      const p = parsed.templates[i]!;
      if (o === p) continue;
      const kind = classifyDivergence(p, o).kind;
      kinds[kind] += 1;
      if (boundOfLine(corpus.lines[i]!, o, 'token') !== null) {
        unreachable[kind] += 1;
        if (kind !== 'shape') {
          console.log(`[${kind}] ${corpus.name}\n  O: ${o}\n  P: ${p}`);
        }
      }
    }
  }
  console.log('all', kinds);
  console.log('unreachable', unreachable);
}

await main();
