/**
 * End to end: lines in, templates and counts out — no model, no network.
 *
 * Run it:
 *
 *   node examples/end-to-end.mjs
 *
 * It is executed by CI on every push, so the snippet below is guaranteed to match the
 * published API rather than the API as it was when this file was written.
 */
import assert from 'node:assert/strict';
import {
  LogParserPipeline,
  LogAggregationEngine,
  SeverityClassifier,
  toAbstractTemplate,
} from '@agentix-e/log-parser-core';

// A few lines from three different services, including one family whose value is a
// literal the template must keep (`WindowsUpdateAgent`) and one whose value is a word
// that only differs in the request method.
const LINES = [
  '10.11.10.1 "GET /v2/servers/detail HTTP/1.1" status: 200 len: 1893 time: 0.2478',
  '10.11.10.1 "GET /v2/servers/detail HTTP/1.1" status: 200 len: 1893 time: 0.2577',
  '10.11.10.1 "GET /v2/servers/detail HTTP/1.1" status: 200 len: 1893 time: 0.2611',
  '10.11.10.1 "POST /v2/os-server-events HTTP/1.1" status: 200 len: 380 time: 0.0913',
  '10.11.10.1 "POST /v2/os-server-events HTTP/1.1" status: 200 len: 380 time: 0.0931',
  '10.11.10.1 "POST /v2/os-server-events HTTP/1.1" status: 200 len: 380 time: 0.0958',
  '10.11.10.1 "DELETE /v2/servers/b9000564 HTTP/1.1" status: 204 len: 203 time: 0.1031',
  '10.11.10.1 "DELETE /v2/servers/b9000565 HTTP/1.1" status: 204 len: 203 time: 0.1055',
  '10.11.10.1 "DELETE /v2/servers/b9000566 HTTP/1.1" status: 204 len: 203 time: 0.1077',
  'ERROR disk read 10 bytes from sda failed',
  'ERROR disk read 20 bytes from sda failed',
  'ERROR disk read 30 bytes from sdb failed',
  'Session: 3f2a_1 initialized by client WindowsUpdateAgent.',
  'Session: 9c1b_2 initialized by client WindowsUpdateAgent.',
];

// 1. Build a pipeline. No provider is injected, so nothing can leave the process.
const pipeline = new LogParserPipeline({ drain: { simTh: 0.7 } });

// 2. Parse the batch. `parseBatch` also runs the deterministic post-passes: it separates
//    the events one wildcard merged, and completes the literal frame a wildcard discarded.
pipeline.parseBatch(LINES);

// 3. Ask for a result per line, the way a consumer would.
const results = LINES.map((line) => {
  const parsed = pipeline.match(line) ?? pipeline.parse(line);
  return {
    line,
    template: parsed.abstractTemplate ?? toAbstractTemplate(parsed.template),
    templateId: parsed.templateId,
  };
});

// 4. One template per event, with the number of lines that mapped to it.
const byTemplate = new Map();
for (const result of results) {
  const bucket = byTemplate.get(result.template) ?? { count: 0, id: result.templateId };
  bucket.count += 1;
  byTemplate.set(result.template, bucket);
}

console.log('--- templates');
console.log('(the id is the cluster; one cluster may hold more than one event)');
for (const [template, { count, id }] of [...byTemplate].sort((a, b) => b[1].count - a[1].count)) {
  console.log(String(count).padStart(3), `#${id}`.padEnd(4), template);
}

// 5. Severity and category are lexical and deterministic; no template needed.
const severity = new SeverityClassifier();
console.log('\n--- severity');
for (const line of LINES.slice(9, 11)) {
  const verdict = severity.classify(line);
  console.log(verdict.severity.padEnd(9), verdict.source.padEnd(11), line);
}

// 6. Per-minute aggregation, for the counts a dashboard needs.
const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000 },
  severity: {},
  categories: {},
});

// A fixed clock keeps the example reproducible, and the template is passed in rather
// than re-derived: the aggregation side must count the *parsed* event type, or the
// dashboard would disagree with the templates printed above.
let now = Date.UTC(2026, 11, 13, 0, 0, 0);
for (const result of results) {
  engine.push({ line: result.line, template: result.template, timestamp: now });
  now += 1000;
}
const [snapshot] = engine.flush();

console.log('\n--- aggregation');
console.log('events', snapshot.eventCount, 'types', snapshot.eventTypeCount);
for (const bucket of snapshot.buckets) {
  console.log(
    String(bucket.count).padStart(3),
    JSON.stringify(bucket.severityHistogram),
    bucket.template,
  );
}

// 7. The counters the pipeline itself reports, which is how you tell "the model did
//    nothing here" from "the model was not asked".
console.log('\n--- pipeline');
console.log('templates        ', pipeline.stats.templateCount);
console.log('events separated ', pipeline.stats.eventsSeparated);
console.log('frames enriched  ', pipeline.stats.frameEnriched);
console.log('tokens           ', pipeline.stats.llmTokensConsumed);

// 8. The invariants behind the output above, asserted so that CI fails — rather than
//    merely printing something odd — if any of them stops holding. They are structural:
//    no magic line counts, so a better algorithm may change the numbers but not these.
const distinct = new Set(results.map((result) => result.template));

assert.equal(results.length, LINES.length, 'every line must produce a result');
assert.equal(
  results.filter((result) => result.templateId === undefined).length,
  0,
  'every line must land in a template',
);

// One cluster, three events: the three request methods share a cluster (same id) but
// must not share a template, and that is precisely what event separation bought.
const ids = new Set(results.slice(0, 9).map((result) => result.templateId));
const requestTemplates = new Set(results.slice(0, 9).map((result) => result.template));
assert.equal(ids.size, 1, 'the three request methods must stay in one cluster');
assert.equal(requestTemplates.size, 3, 'the three request methods must become three templates');

// Two values of a literal-keyed field (`WindowsUpdateAgent`) are one event.
assert.equal(
  distinct.has('Session: <*> initialized by client WindowsUpdateAgent.'),
  true,
  'a shared literal must survive as a literal',
);

// The parse side and the aggregation side must agree on identity, which only happens
// when the parsed template is handed to the aggregator instead of re-derived from text.
assert.equal(snapshot.eventCount, LINES.length, 'every line must be aggregated once');
assert.equal(snapshot.eventTypeCount, distinct.size, 'aggregation must count parsed event types');
assert.equal(
  new Set(snapshot.buckets.map((bucket) => bucket.template)).size,
  distinct.size,
  'every parsed template must have exactly one bucket',
);

// No provider was configured, so the model plane must report that it was never asked.
assert.equal(pipeline.stats.llmTokensConsumed, 0, 'no tokens without a provider');

console.log('\n--- checks');
console.log('all invariants hold');
