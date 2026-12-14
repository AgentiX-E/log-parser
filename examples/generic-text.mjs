/**
 * Any repeated text, not only logs: records, stack frames, request lines.
 *
 * Run it:
 *
 *   node examples/generic-text.mjs
 *
 * The engine mines *templates* — one string per repeated shape, with the parts that vary
 * replaced by a wildcard. A log line is one instance of that problem; a CSV record, a stack
 * frame and a request line are others. What decides whether the shapes are visible is the
 * masking chain: it names the parts of a line that are values, and every example below says
 * which chain it needs and why.
 *
 * CI executes this file on every push, so the API it calls is the published one.
 */
import assert from 'node:assert/strict';
import { LogParserPipeline, MaskingInstruction } from '@agentix-e/log-parser-core';

/** A wildcard is the notation for "this part varied". */
const TEMPLATE_OF = (result) => result.abstractTemplate ?? result.template;

/** Parse a corpus and return one template per line. */
const mine = (lines, options = {}) => {
  const pipeline = new LogParserPipeline(options);
  return { templates: pipeline.parseBatch(lines).map(TEMPLATE_OF), pipeline };
};

// ── 1. Records: a CSV export with a header-shaped prefix ───────────────────────────────
// No configuration: the default chain already reads dates and numbers as values, so the
// record's own words (`order`, `sku-`) survive as text.
const RECORDS = [
  'order,2024-03-12,sku-4471,2,19.90',
  'order,2024-03-12,sku-4472,1,9.95',
  'order,2024-03-13,sku-4471,3,29.85',
];
{
  const { templates } = mine(RECORDS);
  assert.equal(new Set(templates).size, 1, 'one repeated record shape is one template');
  assert.match(templates[0], /^order,/, 'the record type is text the shape keeps');
  assert.match(templates[0], /sku-/, 'the product id keeps its prefix');
  assert.match(templates[0], /<\*>/, 'the quantities are values');
}

// ── 2. Stack frames: a sentence with a call and a source position ──────────────────────
// The interesting part is `com.acme.<*>(Pool.java:<*>)`: the class name varies, the method
// that threw does not, and the source position is a value the template must not lose.
const FRAMES = [
  'java.lang.IllegalStateException: pool exhausted at com.acme.Pool.acquire(Pool.java:88)',
  'java.lang.IllegalStateException: pool exhausted at com.acme.Pool.acquire(Pool.java:88)',
  'java.lang.IllegalStateException: pool exhausted at com.acme.Pool.acquire(Pool.java:91)',
];
{
  const { templates } = mine(FRAMES);
  assert.equal(new Set(templates).size, 1);
  assert.match(templates[0], /pool exhausted at com\.acme\.<\*>/, 'the throwing class is a value');
  assert.match(templates[0], /\(Pool\.java:<\*>\)/, 'the source position is one value');
}

// ── 3. Request lines: a chain written for the syntax ───────────────────────────────────
// The default chain calls a quoted token a value, which would erase `HTTP/1.1` along with
// the method. A chain is a list of `MaskingInstruction`s — a regular expression and the name
// its captured groups are written down as — so a user whose text is not a log writes the two
// rules their syntax needs and keeps the rest of the engine.
const REQUESTS = [
  '203.0.113.7 - - [12/Mar/2024:10:01:02 +0000] "GET /api/v1/orders HTTP/1.1" 200 512 "-" "curl/8.4.0"',
  '203.0.113.7 - - [12/Mar/2024:10:01:03 +0000] "GET /api/v1/orders HTTP/1.1" 200 512 "-" "curl/8.4.0"',
  '198.51.100.9 - - [12/Mar/2024:10:02:44 +0000] "POST /api/v1/orders HTTP/1.1" 201 97 "-" "python-requests/2.31"',
];
const REQUEST_CHAIN = [
  // The method is the only part of the request line that names the event.
  new MaskingInstruction(String.raw`"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)(?=\s)`, 'METHOD'),
  // The timestamp is one field, brackets included.
  new MaskingInstruction(String.raw`\[([^\]]+)\]`, 'STAMP'),
  new MaskingInstruction(String.raw`(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.])`, 'IP'),
  new MaskingInstruction(String.raw`(?<![\w-])(\d+)(?![\w-])`, 'NUM'),
];
{
  const { templates, pipeline } = mine(REQUESTS, {
    drain: { maskingInstructions: REQUEST_CHAIN },
  });
  const ids = REQUESTS.map((line) => pipeline.match(line)?.templateId ?? -1);
  assert.equal(new Set(ids).size, 1, 'one request shape is one event');
  for (const template of templates) {
    assert.match(template, /HTTP\//, 'the protocol survives: it is text, not a value');
    assert.match(template, /"-"/, 'the empty referrer keeps its punctuation');
  }
  // An answer describes its own line: the two curl requests keep the agent frame they
  // share, and the request that carried a different agent does not claim it.
  assert.match(templates[0], /curl\//);
  assert.doesNotMatch(templates[2], /curl\//);
}

// ── 4. The boundary: text that repeats nothing is not merged ───────────────────────────
// A miner that invented a template shared by unrelated lines would be useless: the promise
// is that a template is a shape its lines *share*, and three different sentences share none.
const PROSE = [
  'The deployment finished at noon.',
  'Please rotate the credentials before Friday.',
  'Disk usage on node-7 exceeded the alert threshold.',
];
{
  const { templates } = mine(PROSE);
  assert.equal(new Set(templates).size, PROSE.length, 'no template without shared text');
}

// ── 5. Memory is idempotent: the same line answers with the same event ─────────────────
{
  const { pipeline, templates } = mine(RECORDS);
  const before = RECORDS.map((line) => pipeline.match(line)?.templateId ?? -1);
  pipeline.parseBatch(RECORDS);
  const after = RECORDS.map((line) => pipeline.match(line)?.templateId ?? -1);
  assert.deepEqual(after, before, 're-parsing does not create a second event');
  assert.ok(
    before.every((id) => id >= 0),
    'every line has an event, including the first one seen',
  );
  assert.equal(new Set(templates).size, 1);
}

console.log('generic text: 4 corpora, 5 sections, every assertion held');
