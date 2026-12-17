# Quickstart

## 1. Install

```bash
npm install @agentix-e/log-parser-core @agentix-e/drain-ts
```

Node.js 22 or newer. The packages are ESM; `require()` works through the CommonJS build
that ships alongside the ESM entry point.

## 2. Parse without a model

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline();

const first = pipeline.parse('2026-12-12 08:31:02 ERROR connection refused on port 5432');
const second = pipeline.parse('2026-12-12 08:31:07 ERROR connection refused on port 8080');

console.log(first.template); // <NUM>-<NUM>-<NUM> <NUM>:<NUM>:<NUM> ERROR connection refused on port <NUM>
console.log(second.template); // <NUM>-<NUM>-<NUM> <NUM>:<NUM>:<NUM> ERROR connection refused on port <NUM>
console.log(first.templateId === second.templateId); // true: one event type
```

Two lines that differ only in the port produced **one** template and one event id. That
is the whole job: turn message text into an identity you can count, alert on, and compare
across releases.

### Batch input

```ts
const results = pipeline.parseBatch(lines);
const templates = results.map((result) => result.abstractTemplate);
```

`parseBatch` is the fastest path (one Drain pass, no awaits). `parse()` is equivalent for
a single line.

### Re-reading a table you already learned

```ts
await pipeline.flush(); // settle any pending control-plane work
const hit = pipeline.match(line); // inference only: never mutates the model
if (hit) console.log(hit.template, hit.templateId);
```

`match()` is what you use in production after learning: it answers from the template table
without teaching the model anything new, and it never contradicts `parse()`: a line the batch
templated is a line `match()` recognises, including the cases where a template token carries a
placeholder inside it (`<*>,`, `tag="<*>"`) and the data plane's own matcher cannot read it back.
A `null` is not an error — it means the line was not recognised, and the answer is to parse it:

```ts
const result = pipeline.match(line) ?? pipeline.parse(line);
```

That fallback is cheap (one more data-plane pass) and it is the contract: `match()` never
mutates, so it cannot learn the line it just failed to recognise.

## 3. Inspect what happened

```ts
const stats = pipeline.stats;
console.log(stats.templateCount); // distinct event types learned
console.log(stats.drainHits); // lines absorbed by the prefix tree
console.log(stats.cacheHits); // lines answered from template memory
console.log(stats.llmCalls); // model round-trips (0 here)
console.log(stats.tokensPerThousandLines);
```

Every number in that object is measured, not estimated: token counts come from the
provider's own usage reports and are attributed per call.

## 4. Add a model (optional)

```ts
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

const pipeline = new LogParserPipeline({
  llmProvider: new OpenAICompatibleProvider({
    provider: 'deepseek',
    model: 'deepseek-chat',
    apiKey: process.env.DEEPSEEK_API_KEY!,
  }),
});

pipeline.parseBatch(lines);
await pipeline.flush(); // queued misses are resolved
```

What the model is used for:

1. **Miss resolution** — groups Drain could not place in an existing cluster. Answers are
   validated against the cluster's own members and may only widen a literal the masking
   chain reads as a value or one that carries a digit.

The stage is bounded: `controlPlane.batch.maxSize` caps the work, `controlPlane.budget`
caps the spend, and the data plane answers everything else for free. See
[LLM integration](./llm-integration.md).

> Never commit an API key. Read it from the environment, and keep `.env` out of git.

**What to expect in cost.** On the 16 LogHub-2k corpora (32,000 lines), `deepseek-chat` with
default batching spends roughly **9,400 tokens per 1,000 lines** (~$0.0045 per 1,000 lines,
~$0.14 for the full pass); the deterministic path spends zero and does not need a key. Set
`layers.controlPlane.budget` to cap a production run, and see
[Evaluation](./evaluation.md#cost) for the arithmetic and the repeat protocol.

## 5. Classify and aggregate

```ts
import { LogAggregationEngine } from '@agentix-e/log-parser-core';

const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000, groupBy: ['source'] },
});

for (const line of lines) engine.push({ line, source: 'api-1' });

for (const snapshot of engine.flush()) {
  console.log(snapshot.windowStart, snapshot.buckets.length);
}
```

Severity and category are derived lexically at zero cost, with a taxonomy you can extend.
See [Classification and aggregation](./classification-and-aggregation.md).

## 6. From a terminal

```bash
npx @agentix-e/log-parser-cli parse -i /var/log/nginx/access.log
npx @agentix-e/log-parser-cli parse -i app.log --adapter json
```

## 7. In a browser

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { IndexedDBPersistence } from '@agentix-e/log-parser-browser';

const persistence = new IndexedDBPersistence();
await persistence.init();

// persist between sessions so a returning user does not re-learn their logs;
// a cold start (no saved state) is a no-op
const pipeline = await LogParserPipeline.restored({ persistence });
pipeline.parse('ERROR disk full on /dev/sda1');
await pipeline.persist();
```

The core package has no Node built-ins: tokenization, masking, clustering and scoring all
run unchanged in a browser, a worker, Deno or Bun.

## Where to go next

- [Concepts](./concepts.md) — templates, placeholders, grouping vs parsing, the three match tiers.
- [Configuration](./configuration.md) — every knob, with its default and what it costs.
- [Evaluation](./evaluation.md) — how the accuracy numbers are produced.
- [`examples/end-to-end.mjs`](../examples/end-to-end.mjs) — the whole path in one runnable file:
  parse a batch, read the templates back per line, classify, aggregate, and check the
  invariants that tie the stages together. No provider, no network.
- [`examples/persistence.mjs`](../examples/persistence.mjs) — save a pipeline with a
  persistence provider or a string snapshot, restore it, and check the same line gets the
  same template id as an uninterrupted run.
