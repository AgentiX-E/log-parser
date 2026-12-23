# Integration contracts

The API reference says what the functions do. This page says what an integrator may
rely on when embedding the parser in a service: which state is shared, which fields are
stable, how to reproduce a published figure, and how the host adapters behave under
streaming and concurrency.

## 1. A pipeline is stateful across calls

A `LogParserPipeline` instance learns. Templates, cluster evidence, variance ledgers,
statistics and (with a provider) the token ledger all live on the instance, so a later
call is answered with what earlier calls taught it:

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const stream = new LogParserPipeline();
const first = stream.parse('User alice logged in from 10.0.0.1');
console.log(first.template, first.source);
// 'User alice logged in from <IP>' 'drain-loose' — the first spelling establishes
// the literal part of the template.

const second = stream.parse('User bob logged in from 10.0.0.2');
console.log(second.template, second.source);
// 'User <*> logged in from <IP>' 'drain-strict' — the later spelling widened the
// literal the first line had kept.

const again = stream.parse('User alice logged in from 10.0.0.1');
console.log(again.template, again.source);
// 'User <*> logged in from <IP>' 'drain-strict' — the same line now answers with the
// learned template, not the first call's string.
```

That is the intended model for **one stream**: one instance, one ordered sequence of
lines, cheap after the first sightings. It is also why two independent streams must
not share an instance — a request for tenant A would widen a template tenant B sees,
and `stats`, `templateId` allocation and the token budget would be mixed.

**Per-stream or per-request sessions.** Construct a fresh pipeline, or ask the
existing one for an independent session:

```ts
const worker = new LogParserPipeline({ llmProvider: myProvider });

for (const request of requests) {
  const session = worker.createSession(); // fresh registry, evidence, counters and queue
  const results = session.parseBatch(request.lines);
  // `session` shares configuration and injected collaborators with `worker`,
  // and nothing that either has learned or counted.
}
```

`createSession()` returns a new `LogParserPipeline` built from the configuration
captured at construction. It shares only configuration and injected collaborators
(`llmProvider`, `tokenizer`, `adapter`, `persistence`); templates, `templateId`
allocation, cluster evidence, `stats`, the token ledger and pending control-plane work
are all per session. A plain `new LogParserPipeline(config)` is equivalent when the
configuration is available at the call site.

**Concurrency.** `parseAsync()` serialises calls on one instance through an internal
queue, and a failed call rejects only its own promise. That protects a single stream
from interleaving; it does **not** make one instance suitable for independent
concurrent tenants. Give each concurrent stream its own session. `parseBatch(lines)`
is synchronous and expects the batch to belong to that session's stream order.

**Batch boundaries are part of the input.** `parseBatch(lines)` runs its post-passes
over the lines it was given. Streaming a file in bounded batches is the right shape for
memory, but each batch is a learning step: a template returned for an early line reflects
what was known at that point and may be widened by later lines. For a canonical table of
a known list, parse the whole list in one fresh `parseBatch(lines)` (or call `match()` on
an earlier line after the stream has finished learning).

**Resuming.** State survives restarts through `serializeState()` / `deserialize()` or
an `IPersistenceProvider` (`persist()` / `restore()` / `LogParserPipeline.restored()`).
A restored session continues `templateId` allocation and learned templates so a
resumed run answers like an uninterrupted one; see `examples/persistence.mjs`.

## 2. Deterministic output contract

| Field               | Scope             | Guarantee                                                                              |
| ------------------- | ----------------- | -------------------------------------------------------------------------------------- |
| `logId`             | call / batch      | `parseBatch` assigns the zero-based index (`"0"`, `"1"`, …); `parse` allocates in call order. Deterministic for a given sequence of calls. |
| `template`          | session-dependent | Exact template string with typed placeholders (`<IP>`, `<NUM>`). Same input sequence and configuration ⇒ same string in a fresh process; a long-lived instance may learn a later, wider template (see above). |
| `abstractTemplate`  | session-dependent | The same template with every placeholder collapsed to `<*>`. Use this for cross-tool comparison, panel digests and Loghub scoring. |
| `templateId`        | session-local     | Stable for the lifetime of the session (and across a restore) and assigned in first-seen order. Do not treat it as a content hash or a cross-process identifier. |
| `parameters`        | per line          | One entry per placeholder position in the template (`{ value, maskName }`) in template order. |
| `source`            | history-dependent | Which tier answered: `drain-strict`, `drain-loose`, `drain-synlog`, `cache-hit`, `template-loose`, `shape-recall`, `llm-extracted`. It may change from `drain-loose` to `drain-strict` once the template is learned, so never use it as a content fingerprint. |
| `confidence`        | per line, optional | Provider/tier confidence where available; omitted for deterministic tiers.              |

Two fresh sessions fed the same lines in the same order with the same configuration
produce identical `template`, `abstractTemplate`, `templateId`, `parameters` and
`logId`. Two processes that share one long-lived instance with different histories do
not have to, and that is the statefulness contract above rather than non-determinism.

A canonical, history-free serialisation for downstream hashing or digests:

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';

function canonicalParse(lines: readonly string[]) {
  const session = new LogParserPipeline();
  return session.parseBatch(lines).map((line) => ({
    logId: line.logId,
    template: line.abstractTemplate ?? line.template,
    templateId: line.templateId,
    parameters: line.parameters.map((parameter) => ({
      value: parameter.value,
      maskName: parameter.maskName,
    })),
  }));
}

// Same lines + same configuration + same order -> byte-identical JSON.
const digest = JSON.stringify(canonicalParse(['ERROR disk read 10 bytes from sda failed']));
```

`source`, timestamps and wall-clock statistics are deliberately excluded from that
projection; include them only when the question is "which tier answered in this
session", not "what does this line parse to".

## 3. Template novelty and anomaly baselines

`NoveltyDetector` is an anomaly hook: it receives the same `AggregationSnapshot` that
`LogAggregationEngine` (or `TimeWindowAggregator`) emits and reports templates (or
signatures) not seen inside its retention window.

```ts
import {
  LogAggregationEngine,
  NoveltyDetector,
  composeAnomalyHooks,
} from '@agentix-e/log-parser-core';

const detector = new NoveltyDetector({
  scope: 'template', // 'template' = new event type; 'signature' = new template+group value
  retentionWindows: 720, // remembered windows; 720 one-minute windows = 12 hours
  maxTracked: 10_000, // bounded memory; least-recently-seen evicted first
  bootstrapWindows: 0, // windows remembered silently before reporting starts
  minCount: 1, // fewest events in the window that make a first sight reportable
});

const engine = new LogAggregationEngine({
  aggregation: { windowMs: 60_000 },
  anomalyDetector: composeAnomalyHooks(detector),
});

engine.push({ line: 'GET /health 200', timestamp: 1_700_000_000_000, template: 'GET /<*> <*>' });
const [snapshot] = engine.advance(1_700_000_060_000);
// snapshot.anomalies: [{ kind: 'novelty', template, observed: 1, scope: 'template', signature }]
```

The snapshot shape passed to `observe()` is the public `AggregationSnapshot`:

```ts
{
  windowStart: number,
  windowEnd: number,
  buckets: readonly AggregatedBucket[], // each carries template, signature, count, ...
  eventCount: number,
  eventTypeCount: number,
}
```

`observe(snapshot)` returns the window's `NoveltySignal[]` (also attached to
`snapshot.anomalies` when wired as an engine hook) and advances the detector's clock
from the snapshot's window geometry — elapsed time, not call count. `detector.stats`
exposes `{ tracked, reports, seeded, forgotten, evicted }`. Policy options
(`retentionWindows`, `maxTracked`, `minCount`, `bootstrapWindows`) are not part of the
snapshot; state is versioned and narrowed through `detector.toSnapshot()` and
`NoveltyDetector.fromSnapshot(snapshot)`. `BaselineAnomalyDetector` has the same
`toSnapshot()` / `fromSnapshot()` contract and reports `spike` / `drop` signals against
a learned per-signature baseline; `composeAnomalyHooks` fans one window out to several
hooks and separates the two signal kinds by `kind`.

If all you need is "which templates are new in this batch", diff two fresh sessions
instead of maintaining state:

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';

function templateSet(lines: readonly string[]): Set<string> {
  const session = new LogParserPipeline();
  return new Set(
    session.parseBatch(lines).map((line) => line.abstractTemplate ?? line.template),
  );
}

const baseline = templateSet(baselineLines);
const novel = [...templateSet(currentLines)].filter((template) => !baseline.has(template));
```

That recipe is deliberately per-batch: use `NoveltyDetector` when you want bounded
rolling memory over windows, and the set difference when you want a one-shot report.

## 4. Classification guide

`SeverityClassifier` and `CategoryClassifier` are lexical and synchronous; neither
needs a template or a model.

- **Severity** returns `{ severity, source, confidence }` with canonical levels
  `emergency, alert, critical, error, warning, notice, info, debug` (plus `unknown`
  when nothing matched). `source` is `field` (confidence 1), `syslog-pri` (1), `token`
  (0.95), `keyword` (0.4, only when `keywordFallback: true`) or `none` (0). Numeric
  digits above `7` are ecosystem-specific: pass `numericScale: 'python'` for Python
  `logging` (`20 → info`); `0–7` is always RFC 5424.
- **Category** returns `{ category, confidence, evidence, scores, alternatives }`.
  `evidence` lists the pattern sources that fired for the winner; `alternatives` ranks
  the runners-up, and ties break by `score → priority → registration order`.
  Confidence rises with the winner's evidence and falls when a rival is close
  (one isolated match against no rival is `0.5`; four matches with no rival is about
  `0.8`); `unknown` has confidence `0`. Categories are rule-based and can be coarse
  on formats with no lexical signal — extend the taxonomy with `rules` or
  `extend(rules)` when your domain needs finer labels.

Full examples live in [classification-and-aggregation](./classification-and-aggregation.md).

## 5. Reproducing the zero-token benchmark

The published deterministic figures — 16 Loghub-2k corpora, 32,000 lines, macro
**GA 99.96% / PA 99.93% / PTA 98.90% / RTA 99.45% / FTA 99.16%** at zero tokens — are
produced from public data with no API key:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm benchmark      # downloads the Loghub-2k corpora into .cache/loghub and scores them
pnpm paired-bootstrap
pnpm verify:official   # optional independent check with the official TA-Eval-Rep Python code
```

The corpora are fetched from the public `logpai/loghub-2.0` and `logpai/logparser`
repositories (URLs in `benchmark/corpora.ts`): 14 systems use the Loghub-2.0 corrected
`EventTemplate` annotations; Android and Windows use the original Loghub-1.0 annotation
because Loghub-2.0 does not include them. The input column is `Content`, the oracle is
`EventTemplate` from the same row.

Metric definitions are in [Evaluation](./evaluation.md#metrics): `GA` is strict grouping
accuracy, `PA` line-level exact template accuracy, `PTA`/`RTA`/`FTA` parse-template
precision/recall/F1 over distinct templates, all macro-averaged across corpora. Output
lands in `benchmark/results/loghub.json` and `benchmark/results/leaderboard.md`; the
report is stamped with the commit and node version it was produced from.

## 6. Node and browser adapters

**Node streaming.** `NodeStreamAdapter.fromFile(path)` and `fromStdin()` return async
iterables of non-empty lines backed by `readline`. The iterator pulls from the file
asynchronously, so `for await` gives natural backpressure: parse a bounded batch
before asking for the next line and memory stays proportional to the batch, not the
file.

```ts
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';

const pipeline = new LogParserPipeline();
const BATCH = 500;
let batch: string[] = [];
let lines = 0;

for await (const line of NodeStreamAdapter.fromFile('app.log')) {
  batch.push(line);
  if (batch.length === BATCH) {
    pipeline.parseBatch(batch);
    lines += batch.length;
    batch = [];
  }
}
if (batch.length > 0) {
  pipeline.parseBatch(batch);
  lines += batch.length;
}
// `pipeline.stats.templateCount`, `match()` and `parse()` now cover the whole stream.
```

Keep one pipeline per stream (the session contract above). `examples/streaming.mjs`
runs this end-to-end, asserts fresh-session reproducibility, and persists the state.

**Persistence.** `FilePersistence(filePath)` writes the snapshot to a sibling temporary
file and renames it into place (atomic on the same filesystem; parent directories are
created), and missing files load as `null` (cold start). `MemoryPersistence` holds the
bytes in memory with `hasState()` / `clear()`. Both are synchronous providers consumed
through the async `pipeline.persist()` / `restore()` contract.
`IndexedDBPersistence` in `@agentix-e/log-parser-browser` requires `await init()`
before `saveState()` / `loadState()`; `loadState()` waits for the transaction to commit
and rejects a non-`Uint8Array` value. `LogParserPipeline.restored({ persistence })`
applies a saved snapshot before returning.

**Browser parsing.** `BrowserFileAdapter.fromFileList()`, `fromDragEvent()` and
`fromFetch()` load lines from browser inputs. `WebWorkerPipeline` wraps a dedicated
`Worker` that must import the core pipeline and answer `{ type: 'parse', lines }` with
the parsed result (or `{ error }`). It dispatches one call at a time, queues calls
made while one is in flight and resolves them in order, and `terminate()` rejects
in-flight and queued calls instead of leaving their promises pending.
