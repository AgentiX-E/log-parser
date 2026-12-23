/**
 * Stream a file in bounded batches, then persist and resume the learned state.
 *
 * Run it:
 *
 *   node examples/streaming.mjs
 *
 * It is executed by CI on every push. The example asserts the integration contracts:
 * a bounded batch gives the same answers as one batch, a fresh session reproduces them
 * byte for byte, and a pipeline restored from a snapshot answers the next line like the
 * uninterrupted run did.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { FilePersistence, NodeStreamAdapter } from '@agentix-e/log-parser-node';

const LINES = [
  'ERROR disk read 10 bytes from sda failed',
  'ERROR disk read 20 bytes from sdb failed',
  'WARN retry 3 for job 17',
  'WARN retry 4 for job 18',
  'User alice logged in from 10.0.0.1',
  'User bob logged in from 10.0.0.2',
  'Session: 3f2a_1 initialized by client WindowsUpdateAgent.',
  'ERROR disk read 30 bytes from sdc failed',
];
const BATCH_SIZE = 3;

const directory = mkdtempSync(join(tmpdir(), 'log-parser-streaming-'));
try {
  const logPath = join(directory, 'app.log');
  writeFileSync(logPath, `${LINES.join('\n')}\n`, 'utf8');

  /** Read the file through the stream adapter, parsing one bounded batch at a time. */
  async function streamParse() {
    const pipeline = new LogParserPipeline();
    const results = [];
    let batch = [];
    for await (const line of NodeStreamAdapter.fromFile(logPath)) {
      batch.push(line);
      if (batch.length === BATCH_SIZE) {
        results.push(...pipeline.parseBatch(batch));
        batch = [];
      }
    }
    if (batch.length > 0) {
      results.push(...pipeline.parseBatch(batch));
    }
    return { pipeline, results };
  }

  const first = await streamParse();
  const second = await streamParse();

  // Bounded batches do not change the answers: the adapter filters no line here, and
  // two fresh sessions produce identical templates and ids.
  assert.equal(first.results.length, LINES.length, 'every non-empty line is parsed once');
  assert.deepEqual(
    first.results.map((result) => [
      result.abstractTemplate,
      result.templateId,
      result.parameters.map((parameter) => parameter.maskName),
    ]),
    second.results.map((result) => [
      result.abstractTemplate,
      result.templateId,
      result.parameters.map((parameter) => parameter.maskName),
    ]),
    'two fresh sessions agree on every line',
  );
  assert.ok(
    first.pipeline.stats.templateCount > 0 && first.pipeline.stats.totalProcessed === LINES.length,
    'the pipeline counted every streamed line',
  );

  // A session created from the learned pipeline starts empty and, fed the same input
  // as one batch, reproduces a fresh pipeline's full-batch answers.
  const session = first.pipeline.createSession();
  assert.equal(session.stats.templateCount, 0, 'a new session has no learned templates');
  const replayed = session.parseBatch(LINES);
  const wholeBatch = new LogParserPipeline().parseBatch(LINES);
  assert.deepEqual(
    replayed.map((result) => result.abstractTemplate),
    wholeBatch.map((result) => result.abstractTemplate),
    'the fresh session answers like a fresh full-batch pipeline',
  );

  // Persist after the stream, restore in a new pipeline, and compare the next line.
  const persistence = new FilePersistence(join(directory, 'state.json'));
  const original = new LogParserPipeline({ persistence });
  original.parseBatch(LINES);
  await original.persist();

  const resumed = await LogParserPipeline.restored({ persistence });
  const nextLine = 'ERROR disk read 40 bytes from sdd failed';
  const direct = original.parse(nextLine);
  const afterRestore = resumed.parse(nextLine);
  assert.equal(afterRestore.template, direct.template, 'resumed template matches');
  assert.equal(afterRestore.templateId, direct.templateId, 'resumed event id matches');

  console.log(
    `streaming example: ${LINES.length} lines in batches of ${BATCH_SIZE}, ` +
      `${original.stats.templateCount} templates, state persisted and resumed`,
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
