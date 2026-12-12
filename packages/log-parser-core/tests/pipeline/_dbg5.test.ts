import { it } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

it('dbg5', () => {
  const lines = Array.from({ length: 6 }, () => 'user root logged in');
  const p1 = new LogParserPipeline();
  const out = p1.parseBatch(lines);
  console.log(
    'deterministic templates',
    out.map((r) => r.template),
  );
  console.log('drain cluster', [
    ...(p1 as unknown as { clusterLogs: Map<number, string[]> }).clusterLogs.keys(),
  ]);
  const cluster = p1.drain.miner.drain.idToCluster.get(1);
  console.log('drain template', cluster?.getTemplate());
});
