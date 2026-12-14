# Any repeated line, not only logs

The engine's job is one sentence: **find the lines that repeat the same shape, and say what
the shape is.** A log line is one instance of that problem. A CSV record, a stack frame, an
HTTP request line, a metric scrape and a changelog line are others. Nothing in the data plane
knows what a log is — it tokenises, masks what looks like a value, and clusters the rest — so
the same code mines all of them, and the only thing a caller usually has to decide is *which
parts of their text are values*.

This page is the contract: what is promised for arbitrary text, what decides whether the
shapes are visible, and where the boundary is.

```js
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline();
const [order] = pipeline.parseBatch([
  'order,2024-03-12,sku-4471,2,19.90',
  'order,2024-03-13,sku-4471,3,29.85',
]);
order.abstractTemplate; // 'order,<*>-<*>-<*>,sku-<*>,<*>,<*>'
order.templateId;       // 1 — one event, two lines
```

A runnable version of every example on this page — with assertions — is
[`examples/generic-text.mjs`](../examples/generic-text.mjs), and CI executes it on every push.

## What is promised

| Promise | What it means | How it is checked |
| --- | --- | --- |
| **One template per repeated shape** | Two lines that differ only in values get the same `templateId`. | `examples/generic-text.mjs`, `tests/pipeline/genericText.test.ts` |
| **No template without shared text** | Three unrelated sentences are three events, not one vague one. | same |
| **The shape keeps its words** | `order,`, `sku-`, `Pool.java:`, `HTTP/` survive as text; only values become `<*>`. | same |
| **Every line has an answer** | `parseBatch` returns a result for every submitted line, including the first of its kind. | same |
| **Re-parsing is idempotent** | The same line answers with the same `templateId` before and after a second pass. | same |
| **Zero tokens by default** | No provider means no network; nothing in this page calls a model. | `tests/pipeline/genericText.test.ts` |

What is *not* promised: that the shape the engine finds is the shape you had in mind. If your
text has two fields the default chain cannot tell apart — an order id and a product id, both
digit-bearing — the engine will call both values, because that is what the evidence supports.
The next section is how you change that.

## The lever: the masking chain

A **masking instruction** is a regular expression plus the name its captured groups are
written down as. The chain is the ordered list of them, and it runs before tokenisation, so a
value that the chain names becomes one `<NAME>` token and stops being evidence about the
shape.

```js
import { MaskingInstruction } from '@agentix-e/log-parser-core';

const chain = [
  // The method is the only part of a request line that names the event.
  new MaskingInstruction(String.raw`"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)(?=\s)`, 'METHOD'),
  // A bracketed timestamp is one field, brackets included.
  new MaskingInstruction(String.raw`\[([^\]]+)\]`, 'STAMP'),
  new MaskingInstruction(String.raw`(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.])`, 'IP'),
  new MaskingInstruction(String.raw`(?<![\w-])(\d+)(?![\w-])`, 'NUM'),
];

const pipeline = new LogParserPipeline({ drain: { maskingInstructions: chain } });
```

Three properties make a chain safe to write:

1. **It replaces the default chain, it does not extend it.** `maskingInstructions` and
   `extendedMasking`/`disableMasking` are mutually exclusive on purpose: there is exactly one
   chain, and a rule you did not write is a rule that might erase a word you needed.
2. **Order is part of the algorithm.** Instructions run in sequence, so a broad rule placed
   before a specific one consumes its input. Put the specific rule first.
3. **Every name becomes a placeholder.** `<METHOD>` is recognised by the compiler, the
   canonicaliser and the adoption gate without registering it anywhere, so a custom chain
   needs no second edit.

Two ready-made chains ship when you do not want to write one:

| Option | What it does | When |
| --- | --- | --- |
| default (`extendedMasking: true`) | paths, IPs, block ids, UUIDs, emails, hex, hostnames, numbers, timestamps | log lines; the chain every published accuracy number was measured with |
| `extendedMasking: false` | numbers only | text whose syntax the wider rules would swallow — the request-line example keeps `HTTP/1.1` this way |
| `disableMasking: true` | nothing | text where every digit-bearing token is meaningful; note that this also removes the evidence that makes repetition visible, so expect one event per distinct line |

## Worked examples

### A CSV export

```text
order,2024-03-12,sku-4471,2,19.90
order,2024-03-12,sku-4472,1,9.95
order,2024-03-13,sku-4471,3,29.85
→ order,<*>-<*>-<*>,sku-<*>,<*>,<*>
```

No configuration. The date and the quantities are values under the default chain, and the
record's own words survive. Note what happened to `sku-4471`: the digits were masked and the
prefix kept, so a product id is still recognisable as a product id.

### A stack frame

```text
java.lang.IllegalStateException: pool exhausted at com.acme.Pool.acquire(Pool.java:88)
java.lang.IllegalStateException: pool exhausted at com.acme.Pool.acquire(Pool.java:91)
→ java.lang.IllegalStateException: pool exhausted at com.acme.<*>(Pool.java:<*>)
```

The class name and the source position are values; the exception type, the message and the
file name are text. A stack trace that repeats is one event per *kind* of failure, which is
what grouping a few million frames is for.

### An HTTP request line

With the chain above:

```text
203.0.113.7 - - [12/Mar/2024:10:01:02 +0000] "GET /api/v1/orders HTTP/1.1" 200 512 "-" "curl/8.4.0"
203.0.113.7 - - [12/Mar/2024:10:01:03 +0000] "GET /api/v1/orders HTTP/1.1" 200 512 "-" "curl/8.4.0"
198.51.100.9 - - [12/Mar/2024:10:02:44 +0000] "POST /api/v1/orders HTTP/1.1" 201 97 "-" "python-requests/2.31"
→ one event; the two curl requests answer with
   <*> - - <*> <*> /api/v1/orders HTTP/<*>.<*>" <*> <*> "-" "curl/<*>.<*>.<*>"
  and the third answers with the agent position as a wildcard, because no member wrote its
  agent string: <*> - - <*> <*> /api/v1/orders HTTP/<*>.<*>" <*> <*> "-" <*>
```

The method, the peer, the timestamp and the counters are values; `HTTP/`, the path's literal
segments and the empty referrer's quotes are text. An answer also describes *its own line*: the
request that carried a different user agent does not claim the agent frame its siblings share
(see [Evaluation](./evaluation.md), "a template answers about the line, not about its mask").

## The boundary: repetition is the input

The miner cannot invent a shape. Three sentences that share no text are three events, and
that is the correct answer:

```text
The deployment finished at noon.
Please rotate the credentials before Friday.
Disk usage on node-7 exceeded the alert threshold.
→ 3 templates
```

The same applies inside a line: if every token of every line is a value, there is nothing left
to cluster on and each line becomes its own event. That is a property of the input, not a
defect, and the way out is a narrower chain that keeps the words your text uses to name its
events.

## Combining with the rest of the engine

Everything downstream reads `abstractTemplate` or `templateId`, so it works on non-log text
without a second code path:

| Capability | Reads | Guide |
| --- | --- | --- |
| Severity | the line's text, then the template | [Classification and aggregation](./classification-and-aggregation.md) |
| Category | the template's text | same |
| Windowed counts, rates, anomaly scores | `templateId` | same |
| Cost accounting | tokens per 1,000 lines | [LLM integration](./llm-integration.md) |
| Accuracy measurement | your own annotations | [Evaluation](./evaluation.md) |

`benchmark/loghub-benchmark.ts` accepts `--datasets`, so a private corpus can be scored with
the same metrics and the same code path as the published one; the annotations are a CSV with
`Content` and `EventTemplate` columns.

## Runtime and scale

The engine is ESM, runs on Node.js 22+, Deno, Bun and in browsers, and holds two structures
whose size follows the number of *events*, not the number of lines: the template registry and
the shape memory. Throughput on the published corpora is between 1,500 and 12,000 lines per
second per core depending on line width, measured in
[Evaluation](./evaluation.md#full-scale--the-slices-are-a-sample).
