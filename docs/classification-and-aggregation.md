# Classification and aggregation

Parsing gives you templates. Two questions usually follow immediately: _how bad is this
line?_ and _what kind of thing is it?_ — and then _how many per minute, by source?_

Both layers are lexical and deterministic: no model, no tokens, no network.

## Severity

```ts
import { SeverityClassifier } from '@agentix-e/log-parser-core';

const classifier = new SeverityClassifier();

classifier.classify('<34>1 2026-12-12T08:31:02Z host app 1 - - connection refused');
// { severity: 'critical', source: 'syslog-pri', confidence: 1 }

classifier.classify('{"level":"warn","msg":"retry"}');
// { severity: 'warning', source: 'field', confidence: 1 }
```

The order is fixed, most reliable evidence first:

1. **Explicit field** — a `level`/`severity`/`lvl` field (`level=warn`, `"level":"info"`).
2. **RFC 5424 PRI** — `<PRI>` where severity is `PRI mod 8`, covering the full 0–191 range.
3. **Positional token** — the level word where a format puts it (log4j, JUL, Python, bracket
   prefixes).
4. **Standalone uppercase level word** — `ERROR`, `WARN`, `FATAL`.
5. **Keyword fallback** — only when you ask for it (`new SeverityClassifier({ keywordFallback: true })`),
   because a guess from words like "failed" is a weak signal and should be an explicit choice.

Severity is normalised to eight canonical levels (`emergency`, `alert`, `critical`, `error`,
`warning`, `notice`, `info`, `debug`), with aliases (`fatal → critical`, `panic →
emergency`, `silly → trace`) and numeric scales (`0–7`, pino/bunyan `10–60`). The returned
`source` says which rule decided, so classifier quality is auditable rather than assumed.

**Digits are ambiguous above `7`.** `20` is `debug` in pino/bunyan and `info` in Python's
`logging`, which prints it through `%(levelno)s`. Tell the classifier which ecosystem your
logs come from:

```ts
new SeverityClassifier({ numericScale: 'python' }).classify('x', '20'); // info
new SeverityClassifier().classify('x', '20'); // debug — the pino default
```

`0`–`7` is RFC 5424 in both and is never reinterpreted.

`SEVERITY_NUMBER` maps the levels onto the OpenTelemetry `SeverityNumber` scale when you
need to emit telemetry.

## Category

The built-in taxonomy covers `security`, `database`, `network`, `storage`, `system`,
`lifecycle`, `performance` and `application`, scored by counting independent matching
patterns:

```ts
import { CategoryClassifier } from '@agentix-e/log-parser-core';

const categories = new CategoryClassifier();

categories.classify('authentication failed for user root from 10.0.0.7');
// { category: 'security', confidence: 0.8, evidence: [...], alternatives: [...] }
```

The verdict carries more than a label: `evidence` lists which pattern sources fired, and
`alternatives` ranks the runners-up, so a human can see _why_ a line was classified. Ties
are broken by `score → priority → registration order`, which makes the outcome stable
across runs.

### Extending the taxonomy

Custom categories are first-class — they are evaluated before the built-ins:

```ts
const categories = new CategoryClassifier({
  rules: [
    {
      category: 'billing',
      patterns: [/invoice/i, /charge(?:d|back)?/i, /payment/i],
      weight: 1.5,
      priority: 10,
    },
  ],
});

categories.classify('invoice 8841 charged twice');
// { category: 'billing', ... }
```

You can also start from nothing and define the whole taxonomy yourself:

```ts
new CategoryClassifier({ includeBuiltins: false, rules: myRules });
```

`extend(rules)` returns a _new_ classifier with the extra rules taking precedence, leaving
the original untouched — useful when one tenant needs extra categories.

## Aggregation

`LogAggregationEngine` is the facade that ties classification to windowed counting.

```ts
import { LogAggregationEngine } from '@agentix-e/log-parser-core';

const engine = new LogAggregationEngine({
  aggregation: {
    windowMs: 60_000, // epoch-aligned one-minute windows
    allowedLatenessMs: 5_000, // accept events up to 5s late
    groupBy: ['source'], // split buckets by a dimension
    maxEventTypesPerWindow: 500,
    maxSamplesPerBucket: 3,
  },
});

engine.push({ line, template, timestamp, source: 'api-1', attributes: { region: 'eu' } });

for (const snapshot of engine.advance(Date.now())) {
  console.log(snapshot.windowStart, snapshot.eventCount, snapshot.buckets.length);
}
```

What the engine guarantees:

- **Windows are epoch-aligned**, so two processes aggregate into the same buckets without
  coordinating.
- **Late events land where they belong.** A window closes only once
  `now >= windowEnd + allowedLatenessMs`; before that it stays writable.
- **Cardinality is bounded.** Past `maxEventTypesPerWindow` distinct event types, an
  `<overflow>` bucket absorbs the rest — and it keeps the _total_ count, so a cardinality
  spike is visible instead of silently truncating your data.
- **Identity is stable across windows.** The bucket signature is the template plus the
  grouped attribute values, so the same event type is comparable window over window.

`mergeSnapshots` combines snapshots of the _same_ window from different shards (it throws
on different windows rather than inventing a merge rule), and `rollupSnapshots` sums a
series into a coarser period.

### Anomaly hooks

```ts
import { BaselineAnomalyDetector } from '@agentix-e/log-parser-core';

const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000 },
  anomalyDetector: new BaselineAnomalyDetector({
    alpha: 0.3, // EWMA smoothing
    warmupWindows: 5, // no signals until the baseline exists
    spikeThreshold: 3, // multiples of the expected count
    dropThreshold: 3, // also in standard deviations, for the other direction
    minCount: 5, // ignore noise-level buckets
  }),
});
```

`spikeThreshold` and `dropThreshold` are both **multiples of the standard deviation**, not
ratios of the expected count: a drop of `3` means "three deviations below the baseline", and
`0.3` would flag every rounding difference as an outage.

The detector scores each observation against the baseline built from _previous_ windows, so
a window cannot mask its own anomaly. It also scores tracked-but-missing signatures as an
observed count of zero, which is how a **drop** — the failure mode that dashboards miss
because nothing is being logged — becomes a signal.

That only works if the silent window reaches the detector at all, so aggregation emits it:

```ts
const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000 },
  anomalyDetector: new BaselineAnomalyDetector({ warmupWindows: 3, minCount: 5 }),
});

engine.push({ line: 'GET /health 200', timestamp: T });
engine.advance(T + 60_000); // the window that carried the line
const [quiet] = engine.advance(T + 120_000); // nothing was logged for a whole minute
// quiet.buckets === [], quiet.eventCount === 0, quiet.anomalies[0].kind === 'drop'
```

A window with no events is still a window, the way a histogram with `min_doc_count: 0` keeps
its empty bins. Without it the series simply has no point where the service stopped, and
"nothing happened" is indistinguishable from "nothing was reported". The number of silent
windows one `advance()` may mint is bounded by `maxEmptyWindowsPerAdvance` (default 10,000);
the bound never drops a window that carried events, so a long pause costs a heap of empty
snapshots rather than a lost count. Set `emptyWindows: 'skip'` if you only want busy windows.

## Doing it without the facade

The pieces are exported separately when you already have your own pipeline:

| Piece                                      | Use                                                        |
| ------------------------------------------ | ---------------------------------------------------------- |
| `SeverityClassifier`, `CategoryClassifier` | classification only                                        |
| `TimeWindowAggregator`                     | windowing only; `add`, `advance`, `flush`, `peek`, `stats` |
| `deriveTemplate` / `buildSignature`        | coarse signature when you have no parser                   |
| `mergeSnapshots`, `rollupSnapshots`        | combining shards or periods                                |
| `BaselineAnomalyDetector`                  | anomaly hook only                                          |

`deriveTemplate` is deliberately coarse (it collapses timestamps, UUIDs, IPs, numbers and
quoted strings). Use it when you have no parsed template; prefer a real template when you
do, because the coarse form merges messages a parser would keep apart.
