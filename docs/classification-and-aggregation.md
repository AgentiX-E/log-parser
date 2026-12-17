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
// { severity: 'warning', source: 'token', confidence: 0.95 }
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
// { category: 'security', confidence: 0.5, evidence: [...], scores: Map, alternatives: [] }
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

### Novelty: the other half of a baseline

A baseline detector answers "is this event type louder or quieter than usual". It cannot
answer "is this event type **new**", and the reason is structural rather than a missing
threshold: the first sighting is what _creates_ the baseline, so the most interesting
observation a detector ever gets is the one it files away as history. There is no earlier
mean for it to deviate from, and a `score` of zero would rank a brand-new failure mode below
a rounding difference.

`NoveltyDetector` is that missing mechanism. It remembers which templates it has seen and
reports the ones it has not:

```ts
import { NoveltyDetector, composeAnomalyHooks } from '@agentix-e/log-parser-core';

const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000 },
  anomalyDetector: composeAnomalyHooks(
    new BaselineAnomalyDetector({ warmupWindows: 5 }),
    new NoveltyDetector({ retentionWindows: 720 }),
  ),
});

engine.push({ line: 'GET /health 200', timestamp: T, template: 'GET /<*> <*>' });
const [first] = engine.advance(T + 60_000);
// first.anomalies[0] === { kind: 'novelty', template: 'GET /<*> <*>', observed: 1, scope: 'template', signature: … }
```

| Option             | Default    | Meaning                                                                                           |
| ------------------ | ---------- | ------------------------------------------------------------------------------------------------- |
| `scope`            | `template` | `template` reports a new event type; `signature` also reports a known type from a new group value |
| `retentionWindows` | `720`      | windows a sighting is remembered for (720 one-minute windows is twelve hours)                     |
| `maxTracked`       | `10_000`   | most keys held at once; the least recently seen is dropped first                                  |
| `bootstrapWindows` | `0`        | windows to remember without reporting, for attaching to an already-running system                 |
| `minCount`         | `1`        | fewest events in the window that make a first sight worth reporting                               |

The two scopes answer different questions and both are legitimate. With `groupBy: ['host']`,
`scope: 'template'` says "a request path I have never seen" and `scope: 'signature'` says "a
host I have never seen", which is why the scope is part of the state rather than a display
detail.

Three properties are worth knowing before you set `retentionWindows`:

- **Ageing is measured in elapsed windows, not in calls.** The window index comes from the
  snapshot's own geometry, so a caller using `emptyWindows: 'skip'` still ages its memory by
  real time instead of by how often it happened to call `observe`.
- **The memory is bounded, and forgetting is visible.** Past `maxTracked`, the least recently
  seen key is dropped; past `retentionWindows`, a key simply expires. Both are counted
  (`stats.evicted`, `stats.forgotten`), and neither is silent: a type unseen for longer than
  the retention window reports as novel again, because with a bounded memory it is no longer
  distinguishable from one never seen. Raise `retentionWindows` if that matters more than the
  memory.
- **A novelty carries a count, not a sigma.** `observed` is the window's volume for that type,
  summed over its groups, and signals are ordered by it. Deviations stay ordered by
  magnitude inside their own detector; the composition does not merge the two rankings,
  because a first sighting and a spike are not comparable numbers.

### Several mechanisms, one channel

`composeAnomalyHooks` fans a window out to every hook and returns their signals in the order
the hooks were given. The engine keeps a single `anomalies` array on purpose: a consumer
should read one channel rather than poll three, and each arm of `AggregationSignal` says what
it measured.

```ts
const hook = composeAnomalyHooks(new BaselineAnomalyDetector(), new NoveltyDetector());
hook.observe(snapshot); // every hook advanced, both mechanisms reported
```

The union is discriminated on `kind`: `spike` and `drop` carry `score`, `expected` and
`observed`; `novelty` carries `observed` and `scope`. Switching exhaustively is the point —
the two arms are different questions, and a consumer that treats `score` as always present
would rank a first sighting against a spike.

### A baseline that survives a restart

A detector state lives in memory, so a restarted process has no history: it reports nothing
for the length of its warm-up, which is exactly the window in which a deploy is most likely to
be followed by the incident. Both detectors serialize:

```ts
import { writeFileSync, readFileSync } from 'node:fs';

// on shutdown, or on a timer you choose
writeFileSync('baseline.json', JSON.stringify(detector.toSnapshot()));

// on start
const detector = BaselineAnomalyDetector.fromSnapshot(
  JSON.parse(readFileSync('baseline.json', 'utf8')),
  {
    warmupWindows: 5,
  },
);
```

The body is versioned (`version: 1`) and self-describing (`detector: 'baseline'`), and the
reader refuses a body it cannot trust — an unknown version, another detector's snapshot, a
non-finite number, a duplicate signature, or more rows than the detector is configured to
hold — with a message that names the field (`baselines[3].mean must be a finite number`). A
half-restored baseline is worse than none: it would compare live traffic against rows nobody
validated.

What the snapshot deliberately does **not** contain is policy: `alpha`, the thresholds, the
warm-up length, `retentionWindows`. Those belong to the process that starts, and a restart
that changes them is a deliberate change. What it does contain is anything that changes the
_meaning_ of a row, which is why the novelty snapshot writes its `scope` down — rows keyed by
template and rows keyed by signature are not the same memory.

Writing a snapshot is the caller's decision, so it is a plain object and not a file format:
`JSON.stringify` is the intended path, the shape is stable within a version, and nothing in
core touches the filesystem (it runs in browsers too).

### Memory is bounded, on purpose

Both detectors hold at most a configured number of rows (`maxTrackedSignatures`, default
100,000; `maxTracked`, default 10,000) and drop the least recently observed one to stay inside
it. Without a bound, a detector under `groupBy: ['host']` grows once per distinct value for
the life of the process, and the "went silent" pass — which must look at every tracked
signature on every window — pays that growth on each window.

The eviction choice is not arbitrary: the least recently observed signature is also the one
silent longest, and a baseline whose series has gone to zero can no longer report a drop
(its expectation is below `minCount`), so the least useful row goes first. A signature that
returns after being evicted is re-learned as a first sighting rather than compared against a
baseline the detector no longer holds.

## Doing it without the facade

The pieces are exported separately when you already have your own pipeline:

| Piece                                      | Use                                                        |
| ------------------------------------------ | ---------------------------------------------------------- |
| `SeverityClassifier`, `CategoryClassifier` | classification only                                        |
| `TimeWindowAggregator`                     | windowing only; `add`, `advance`, `flush`, `peek`, `stats` |
| `deriveTemplate` / `buildSignature`        | coarse signature when you have no parser                   |
| `mergeSnapshots`, `rollupSnapshots`        | combining shards or periods                                |
| `BaselineAnomalyDetector`                  | deviation hook only                                        |
| `NoveltyDetector`                          | first-sight hook only                                      |
| `composeAnomalyHooks`                      | run several hooks over one window                          |

`deriveTemplate` is deliberately coarse (it collapses timestamps, UUIDs, IPs, numbers and
quoted strings). Use it when you have no parsed template; prefer a real template when you
do, because the coarse form merges messages a parser would keep apart.
