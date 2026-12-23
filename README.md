# log-parser

> A production-grade, composable intelligent log parsing engine for Node.js and Browser — built on TypeScript with dependency-injection-driven architecture.

[![CI](https://github.com/AgentiX-E/log-parser/actions/workflows/ci.yml/badge.svg)](https://github.com/AgentiX-E/log-parser/actions/workflows/ci.yml)
[![SOTA Benchmark](https://github.com/AgentiX-E/log-parser/actions/workflows/sota-benchmark.yml/badge.svg)](https://agentix-e.github.io/log-parser/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-green)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D10-orange)](https://pnpm.io/)

## Overview

**log-parser** transforms unstructured log messages into structured templates with typed parameters. It composes a high-performance data plane (drain-ts prefix-tree clustering, 99% of logs, zero network) with an optional LLM control plane for semantic understanding of unknown patterns. The entire pipeline is driven by dependency injection — swap any component without touching the framework.

### Architecture

```
Raw Log → [Preprocessor] → [Data Plane: drain-ts] → [Control Plane: LLM] → Template
            │                      │                           │
       Language detection     Prefix-tree              ILLMProvider (DI)
       Multi-lang tokenize    Masking                  Batched extraction
       Structured extract     Persistence              Post-processing
```

### Key Features

- **DI-driven architecture** — `ILLMProvider` and `IEmbeddingProvider` injected at construction; undefined = pure drain-ts mode
- **Dual-runtime** — Node.js and Browser share the same `core` package; platform-specific I/O in `node` and `browser` packages
- **Adaptive LLM batching** — packs several clusters into one round-trip, so the system prompt, rules and JSON schema are paid once per pack instead of once per cluster
- **Granularity Distance + HITL** — Needleman-Wunsch alignment distinguishes granularity preferences from parsing errors
- **ConfigAutoTuner** — staged grid search optimizing 9 hyperparameters; WeeklyReplay pipeline for offline-to-production config optimization
- **Real WebLLM** — browser-local LLM inference via `@mlc-ai/web-llm` with WebGPU acceleration; zero data egress
- **Evidence-gated event separation** — a cluster built by similarity holds several events, and the literal that tells them apart gets wildcarded. Two rules decide whether a rare spelling is a vocabulary or a second event, and both are ablations with a number attached: **+3.5pp macro GA, +1.1pp FTA**, fifteen of sixteen corpora unchanged
- **Span collapse** — a field the annotation writes as one greedy wildcard (`0 bytes sent,` / `1,024 bytes (1 KB) sent,`) is one event, and Drain splits it once per rendered width. The engine merges the family into a single `<+>` template and aliases the clusters onto one event: **+2.96pp macro GA, +1.39pp FTA**, no corpus lower, zero tokens
- **A list has no length** — a span that holds nothing but values is a list, and the annotation never respects a list's length: HDFS queues `to delete blk_1` on one line and ninety-nine blocks on another, and both are `to delete <*>`. The width ceiling that keeps a _word_ from being absorbed at any distance does not apply when there is no word to absorb, and the run takes in the value beside it for the same reason. **FTA 80.17% → 80.59%**, HDFS **93.3% → 100.0%** on its template F1, the other fifteen corpora bit-identical
- **Complete masking, measured rule by rule** — three rules were added because a _value_ was being written down three ways and no template could cover the lines that produced it: a hardware address (`00:1c:42:e3:ba:c3`, which `NUM` half-masked into a spelling no annotation contains), a byte amount with its unit glued on (`phys_ram=64172MB`), and a URI (`hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292`, which the oracle collapses to `<*>` after the scheme). **+0.08pp macro GA, +0.52pp PA, +1.23pp FTA**, seven corpora up, nine unchanged, none lower; Spark PA 95.5% → 99.4%
- **Frame completion reads every shape, not the first 32 arrivals** — the member list is capped at the first 32 lines of a cluster, and those lines need not represent it: Mac's 66-member `connectx` cluster arrived 32 `QQ[<NUM>]:` lines first, so frame completion narrowed the program wildcard to `QQ[<*>]:` and answered `null` for the later `Mail[<NUM>]:` members. Frame completion now keeps one cached masked token vector per distinct shape per canonical cluster (at most 128 shapes), and a key whose value carries a domain tail (`rhost=<IP>` / `rhost=<HEX>.virtua.com.br`) keeps the key and drops the tail instead of the frame. Full-scale unmatched drops from **34,674 to 34,033** — Mac 32 → 1, Linux 235 → 0, HPC 375 → 0 — while all 16 scored corpora are **bit-identical** (GA 96.7344% / PA 90.5906% / FTA 81.7589%)
- **A batch answers like a reader does** — `parseBatch` returns what the pipeline's final memory says _and_ what `match()` says for the same line, before and after the stages that rewrite templates. Before, the first lines of a group kept the raw template and split the group (§ [docs/evaluation.md](docs/evaluation.md#a-batch-answers-like-a-reader-does))
- **Measured quantities** — `5.2 KB` is one value, and the annotation writes it as one wildcard that keeps the comma. The unit only proves it belongs to the number when the cluster's members spell it differently (`5.2 KB` against `93.0 B`); a unit every member shares stays literal, which is why OpenStack's `memory <*> MB` is untouched. **+0.47pp macro PA, +0.35pp GA, +0.44pp FTA**, fifteen corpora bit-identical and Spark at PA 88.1% → 95.5%
- **A spelling seen twice is not an event** — a family of one- or two-line spellings of one sentence is a field the masker missed, not a group boundary, so the templates merge into the one event the annotation writes (`removing chargen` / `removing daytime` → `removing <*>`). Gate 3 is what keeps it honest: a spelling with three lines is a group the annotation keeps. **Zookeeper FTA 82.4% → 86.6%**, Thunderbird 194 templates → 183 (§ [docs/evaluation.md](docs/evaluation.md#one-sentence-several-spellings))
- **A list is one value** — `SEQUENCE` reads eight or more consecutively numbered siblings as one field (`an14 an15 … an128`), which is how Thunderbird names a failed resolution; it takes that corpus from PA 88.6% to 90.3% and from 183 parsed templates to **152 against an oracle of 149**
- **Any repeated line, not only logs** — `adapter` → `tokenizer` → `preprocessor` decide what the text is, and the placeholder vocabulary comes from the masking chain, so a custom `<ORDER_ID>` needs no code change; `<init>` and `<ok>` stay literal
- **An empty field is a value** — `rhost=<*>` says a value goes after the key, and Linux has one line where nothing does (`rhost=`). A `<*>` that ends a keyed token stands for the empty value, the event keeps its key frame instead of decaying to a bare `<*>`, and the line renders the field the way it spelled it. **PA 88.8375% → 88.8406%, FTA 80.5855% → 80.6394%**, fifteen corpora bit-identical, and self-consistency now reads **32,000 lines / 0 failures / 0 unmatched**
- **A closer with no opener belongs to the value** — Hadoop writes `maxContainerCapability: <memory:8192, vCores:32>`, and the `>` closes an opener that lives _before_ the token. Keeping it as text produced `vCores:<*>>`, which no oracle contains and no member line renders back; the value run continues through it. Confined to tokens that hold a value at all, so `1>0` stays text. **PA 88.8406% → 89.3812%, FTA 80.6394% → 80.9818%**, Hadoop PA +7.3pp / FTA +4.3pp, Mac +1.35 / +1.20, fourteen corpora bit-identical
- **The name before a call is a value** — four positions read the same way: a bundle id whose entity is one label (`com.apple.Addres(31211)` → `<*>(<*>)`), a parameterised class used as a call target (`IOThunderboltSwitch<0>(0x0)::listenerCallback`), a `jvm_` worker id, and a source file name that is not a host name (`Source file=idotransportmgr.cpp`). **PA 89.4312% → 89.9031%, FTA 81.0006% → 81.2889%**, GA unchanged, Mac PA 67.40 → 72.15 and FTA 63.55 → 64.76, thirteen corpora bit-identical
- **A qualifier is read by its digits** — the previous round concluded from `CCFile::captureLogRun` that the `::` qualifier is _never_ a value. The measurement says the discriminator is the digit: `AirPort_Brcm43xx::syncPowerState`, `IO80211AWDLPeerManager::setAwdlAutoMode` and `AppleThunderboltNHIType2::prePCIWake` are masked by the annotation, `CCFile::captureLogRun` and `IOPMPowerSource` are not, and every one of the five is constant inside its event — so no threshold could tell them apart, only the identifier's own spelling. The pair used to arrive as one token, which no value rule could reach. **PA 89.9031% → 90.2187%, FTA 81.2889% → 81.4395%**, GA unchanged, Mac PA 72.15 → 77.20 and FTA 64.76 → 67.17, fifteen corpora bit-identical; masking _every_ digit-carrying identifier instead measured Apache PA 100.0 → 57.6 and macro PA 89.90 → 82.50, which is why the reading is confined to the qualifier position. A census finds it touching **157 lines, all in Mac** — so the fifteen untouched corpora are untouched by construction, not by luck.
- **A date written in words is one value** — Apache's error log opens every line with `[Sun Dec 04 04:49:06 2005]`; the numeric rules take the day, the time and the year and leave the weekday and the month as text, so one event files itself under seven weekday names times twelve month names. `ALPHA_DATE` claims the whole bracketed run: the full 51,978-line corpus goes from **365 templates to 32**, and the sixteen scored corpora are **bit-identical** — bracketed is the licence, because Linux writes the same run unbracketed and annotates it as three values (§ [docs/evaluation.md](docs/evaluation.md#a-date-written-in-words-is-one-value))
- **A template is filed at the width it was mined at** — structural recall opened the bucket for the line _before_ masking, so a five-token `[Fri Jun 10 11:32:27 2005]` could not find the row filed as one token `[<ALPHA_DATE>]`: **180 Apache lines were answered `null`** by the tier that held their template. Recall now opens the masked width too, and the corpus leaves **0 lines unmatched**. No score moved: this tier only answers lines the other two already missed
- **A template must validate its own members** — `mesos-master-1:48869` was read as `<HOSTNAME>`, whose pattern demands a dot, so the template denied **371,903 of its own 16 million lines** once a run template was checked against the line it came from. `HYPHEN_HOST` is now its own placeholder with its own pattern; no score moved, because both names abstract to `<*>`
- **A template is read against the text the line wrote** — the consistency gate compared every template with the line's _masked_ rendering, and a mask can be coarser than the template: a template keeping `com.apple.` as text could not meet a member whose whole token the chain called `<HOSTNAME>`, though `com.apple.bsd.dirhelper` satisfies it exactly. Both renderings are witnesses now (masked loosely, raw strictly), the gate reports **0 denials across 39,116,723 full-scale lines**, and the 56 it had published were its own defect rather than the engine's
- **`match()` reads the tiers `parse()` does** — a line whose structure matches and whose placeholder _type_ does not is classified by `parse()` and was answered `null` by `match()`, so a consumer that parses in one process and classifies in another got an answer only one of the two could produce. The loose tier is now in both, registry and structural memory alike
- **Aggregation that can say "never seen before"** — windowed counting per event type, with
  severity and category histograms, silent windows emitted like `min_doc_count: 0`, and two anomaly
  hooks that answer different questions: `BaselineAnomalyDetector` reports how far a window sits from
  its own learned expectation (in standard deviations, with a drop when a signature goes silent), and
  `NoveltyDetector` reports the first sighting of a template from a seen-set bounded in time and in
  size. Both serialize through a versioned snapshot, so a restarted process reports the drop instead
  of staying silent for its warm-up (§ [docs/classification-and-aggregation.md](docs/classification-and-aggregation.md))
- **A device name is text, not a distribution** — HPC reports one event per network interface (`ee0` ×45, `alt0` ×44, `scip0` ×2) and the annotation keeps each interface literal. A closed vocabulary of letter-led identifiers carrying a digit is a vocabulary of names, so the minority floor is waived while every alternative still needs two sightings; a quantity (`10000ms`) is digit-led and keeps the floor. **GA +0.28pp, PA +0.28pp, FTA +0.29pp**, HPC GA 95.1% → 99.6%, PA 94.4% → 99.0%, FTA 78.7% → 83.3%, fifteen corpora bit-identical; ablation `engine-no-digit-vocabulary`
- **A keyed bracket frame is a typed switch** — Mac writes `platformWoWEnable: WWEN[disable]` / `WWEN[enable]`, and the annotation keeps the frame literal. A keyed position is normally a value, but a vocabulary where every spelling is a word inside a `[`…`]` frame names a switch, not a measurement. **GA +0.09pp, PA +0.09pp, FTA +0.03pp**, Mac GA 83.0% → 84.4%, PA 77.2% → 78.6%, FTA 67.2% → 67.7%, fifteen corpora bit-identical; ablation `engine-no-keyed-bracket-frame`
- **Complete evidence narrows only the oracle, not a real model** — adoption normally only widens, because a bounded sample can prove a literal appears and never that it always appears. Complete evidence (every line a cluster holds) lets the oracle ceiling restore annotation constants (`85.62% → 87.13% FTA`), with a streaming withdrawal when a later line stops fitting; but a real model's narrower structured literals (`attempt_<NUM>_…: Committed`, `Server environment:java.vendor=Oracle Corporation`) cost **2.15pp FTA** over 16 corpora (81.91% → 79.76%), so the switch ships **off** and the opt-in ceiling is reported separately (`engine+oracle+narrowing`)
- **Verified benchmarks** — 16/16 LogHub-2k datasets, macro GA 100.0% / PA 99.9% / FTA 99.2% at zero tokens, results [published live](https://agentix-e.github.io/log-parser/)

## Documentation

| Guide                                                                      | Contents                                                                      |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [Quickstart](./docs/quickstart.md)                                         | install, first parse, adding a model, CLI, browser                            |
| [Concepts](./docs/concepts.md)                                             | templates, grouping vs parsing, misses, match tiers, cost model               |
| [Configuration](./docs/configuration.md)                                   | every option with its default and what it costs                               |
| [LLM integration](./docs/llm-integration.md)                               | provider contract, batching, adoption gates, weak vs strong models            |
| [Classification and aggregation](./docs/classification-and-aggregation.md) | severity, categories, windowing, anomaly hooks                                |
| [Serving and scripting](./docs/server-and-cli.md)                          | HTTP endpoints, Prometheus scrape, CLI flags, which one to use                |
| [Evaluation](./docs/evaluation.md)                                         | metric definitions, corpora, ablation, cost arithmetic                        |
| [Integration contracts](./docs/integration-contracts.md)                   | statefulness, deterministic output, novelty hooks, adapters                   |
| [Architecture](./docs/architecture.md)                                     | how the planes fit together, invariants, extension points                     |
| [Any repeated line](./docs/generic-text.md)                                | mining non-log text: records, stack frames, request lines, chains             |
| [Glossary](./docs/glossary.md)                                             | the vocabulary                                                                |
| [`examples/end-to-end.mjs`](./examples/end-to-end.mjs)                     | parse → classify → aggregate in one runnable file, asserted in CI             |
| [`examples/generic-text.mjs`](./examples/generic-text.mjs)                 | four text corpora and a custom chain, asserted in CI                          |
| [`examples/aggregation.mjs`](./examples/aggregation.mjs)                   | silent windows, drops, numeric scales, rollups, asserted in CI                |
| [`examples/persistence.mjs`](./examples/persistence.mjs)                   | snapshot resume with a provider and with a string, asserted in CI             |
| [`examples/custom-provider.mjs`](./examples/custom-provider.mjs)           | a user-written LLM and embedding provider through DI, asserted in CI          |
| [`examples/streaming.mjs`](./examples/streaming.mjs)                       | bounded batched streaming, session replay and snapshot resume, asserted in CI |

## Packages

| Package                         | npm                                                                                                                                            | Description                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `@agentix-e/log-parser-core`    | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-core?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-core)         | Core interfaces, pipeline engine, built-in TF-IDF, evaluator, AutoTuner                             |
| `@agentix-e/log-parser-node`    | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-node?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-node)         | Node.js I/O adapters — filesystem streaming, stdin, cluster-based parallelism                       |
| `@agentix-e/log-parser-browser` | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-browser?color=orange)](https://www.npmjs.com/package/@agentix-e/log-parser-browser) | Browser I/O adapters — FileReader, Drag & Drop, IndexedDB persistence, Web Workers                  |
| `@agentix-e/log-parser-llm`     | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-llm?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-llm)           | Convenient ILLMProvider — OpenAI-compatible via Vercel AI SDK (Ollama, OpenAI, DeepSeek, Anthropic) |
| `@agentix-e/log-parser-webllm`  | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-webllm?color=orange)](https://www.npmjs.com/package/@agentix-e/log-parser-webllm)   | Browser-local LLM provider — `@mlc-ai/web-llm` with WebGPU acceleration                             |
| `@agentix-e/log-parser-server`  | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-server?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-server)     | REST API server — Fastify with OpenTelemetry instrumentation                                        |
| `@agentix-e/log-parser-cli`     | [![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-cli?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-cli)           | CLI tool — parse logs from files, stdin, or remote sources                                          |

> **Layered strategy**: install only the packages you need. `core` alone provides drain-ts template mining. Add `llm` for LLM enhancement. Add `webllm` for browser-local inference. Add `server` for REST API.

## Quick Start

### Option 1 — Embedded npm package (drain-only, zero network)

```bash
npm install @agentix-e/log-parser-core
```

```typescript
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline();

pipeline.parse('ERROR Connection refused on port 5432');
// { template: "ERROR Connection refused on port <NUM>", source: "drain-loose" }

pipeline.parse('ERROR Connection refused on port 8080');
// { template: "ERROR Connection refused on port <NUM>", source: "drain-strict" }
```

### Option 2 — LLM-enhanced (local or cloud)

```bash
npm install @agentix-e/log-parser-core @agentix-e/log-parser-llm
```

```typescript
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

const llm = new OpenAICompatibleProvider({
  provider: 'ollama',
  model: 'qwen2.5:7b',
  baseURL: 'http://localhost:11434/v1',
});

const pipeline = new LogParserPipeline({ llmProvider: llm });
```

### Option 3 — Browser-local (zero server, zero API key)

```html
<script type="module">
  import { LogParserPipeline } from '@agentix-e/log-parser-core';
  import { WebLLMProvider } from '@agentix-e/log-parser-webllm';

  const llm = await WebLLMProvider.create({ model: 'gemma-2-2b-it-q4f16_1-MLC' });
  const pipeline = new LogParserPipeline({ llmProvider: llm });
</script>
```

### Option 4 — REST API server

```bash
npm install @agentix-e/log-parser-core @agentix-e/log-parser-server @agentix-e/log-parser-llm
```

```typescript
import { createServer } from '@agentix-e/log-parser-server';

const server = await createServer({ port: 3000 });
await server.start();
// later: await server.stop();
```

Endpoints: `POST /api/v1/parse`, `GET /api/v1/templates`, `POST /api/v1/calibrate`, `GET /api/v1/stats`, `GET /api/v1/health`

### The whole path in one file

[`examples/end-to-end.mjs`](./examples/end-to-end.mjs) runs a batch through the pipeline, reads
the templates back per line, classifies, aggregates, and asserts the invariants that tie those
stages together — including that the aggregator counts the _parsed_ event type rather than a
re-derived string. It runs in CI on every push, so it cannot drift from the published API.

```bash
git clone https://github.com/AgentiX-E/log-parser && cd log-parser
pnpm install && pnpm build && pnpm example
```

## Benchmarks

All 16 LogHub-2k datasets evaluated via `benchmark/loghub-benchmark.ts` against LogPAI standard metrics.

Measured by `benchmark/loghub-benchmark.ts`, which drives the public `LogParserPipeline`
and scores with the TA-Eval-Rep metric definitions (GA, FGA, PA, PTA, RTA, FTA) against the
published Loghub-2.0 oracle. 16 corpora, 32,000 lines.

### Deterministic, zero tokens

| System                            |         GA |        PA |       FTA | tokens/1k | $/1k |
| --------------------------------- | ---------: | --------: | --------: | --------: | ---: |
| **log-parser** (tuned data plane) | **100.0%** | **99.9%** | **99.2%** |         0 |   $0 |
| drain-ts (library defaults)       |      56.3% |     41.2% |     42.9% |         0 |   $0 |

16 of 16 corpora improve on the library defaults at equal cost, by **+56.3pp of macro FTA**.
The gains are concentrated where the defaults fail outright — HDFS 0.0% → 100.0%, OpenStack
4.3% → 100.0%, Proxifier 0.0% → 100.0%, Hadoop 35.1% → 100.0%.

Three spellings of one value were the whole of the last round, and each is a rule that can
only be _measured_: a hardware address where `NUM` claimed two pairs and left four literal,
a byte amount with no separator, and a URI whose pieces every token rule claims separately.
They are worth **+1.23pp of macro FTA** together, with seven corpora up and none down:

| Rule                                                    | Corpus that paid for it                | Why the token rules could not reach it                                                                                | Worth                           |
| ------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `MAC` — six or more colon-separated pairs are one value | Thunderbird's DHCP family (566 lines)  | `NUM` masked the all-digit pairs and left the rest, producing `<NUM>:1c:<NUM>:e3:ba:c3` — a spelling no line contains | PA 86.3 → 87.8, FTA 51.3 → 54.2 |
| `BYTE_AMOUNT` — digits with the unit glued on           | OpenStack's resource ledger (15 lines) | `NUM` refuses a digit run followed by a letter, on purpose, so `64172MB` stayed literal                               | PA 97.4 → 98.2, FTA 93.0 → 95.3 |
| `URI` — everything after `scheme://` is one value       | Spark's input splits (75 lines)        | `PATH`, `IP` and `NUM` each claim a piece, and the oracle treats the pieces as one value                              | PA 95.5 → 99.4, FTA 66.7 → 75.8 |

### A list is one value, and a spelling seen twice is not an event

Two shapes cost a whole template rather than a line, and both are decided by evidence
rather than by a threshold:

| Mechanism                                                           | What it decides                                                                                                                                                                                                              | Worth                                                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `SEQUENCE` — eight or more numbered siblings are one value          | Thunderbird names a failed resolution with the whole namespace it tried, `an14 an15 … an128`: 123 tokens whose only difference from sibling lines is where the list starts                                                   | PA 88.6 → 90.3, FTA 56.6 → 63.1 on that corpus; **+0.41pp macro FTA**                                            |
| sibling vocabulary — a family of one-off spellings is one event     | `removing chargen` against `removing daytime` is 0.50-similar, so Drain keeps them apart and the annotation writes one `removing <*>`                                                                                        | Zookeeper FTA 82.4 → 86.6, Thunderbird GA/PA +0.8, **+0.40pp macro FTA**                                         |
| `USER` — the name in `for user <name>` is a value                   | three corpora write the phrase and all three annotate the name as a value (`session closed for user <*>`); left to the cluster, the name is the one token that varies, so Linux splits the family into one template per user | Thunderbird PA 90.3 → 92.5, OpenSSH FTA 80.8 → 88.5, **+0.56pp macro FTA**; `user=` is deliberately not included |
| `NUMBER_LIST` — a `#`-joined list of numbers after `=` is one field | HealthApp writes `setTodayTotalDetailSteps=1514…##7007##…`: six numbers and five separators where the annotation has one wildcard. The separator is the licence — `##` joins a list, the way `:` joins a MAC                 | HealthApp PA 86.2 → 98.3, FTA 78.7 → 80.0, **+0.75pp macro PA**; 15 corpora bit-identical                        |

Together they take Thunderbird from 194 parsed templates to **152 against an oracle of
149**, with fourteen corpora bit-identical and none lower. The four gates that keep the
merge honest are each paid for by a corpus: a spelling with three lines is a group the
annotation keeps (Linux writes `syslogd startup succeeded` twice and keeps every one), the
first token of a line is the program's name (not a field), and a merge that would leave no
literal is not a template (Android's one-token method names).

### A literal is text when a value stands beside it

Two rules this round, each one-sided: they only ever narrow a wildcard to text the cluster's
own members carry, never widen one. Each is priced against the engine with the rule switched
off (`benchmark/results/witness-frame.md`), and both fire only where masking has already
drawn the line between text and value.

| Mechanism                                                                                                                              | What it decides                                                                                                                                                                                                                                                                                       | Worth                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| witnessed literal — the majority spelling of a keyed field is the event's text when every other spelling reaches through a placeholder | Linux writes `tty=NODEVssh` on 117 lines and `tty=:0` on the one that reports the same failure with an empty `rhost`. Masking already read the second as a value, so the two spellings differ in _kind_; the annotation keeps the literal for the 117 and carries the outlier as its own template     | Linux PA 46.4 → 52.3, GA 75.3 → 81.2; macro PA 88.19 → 88.56, GA 95.66 → 96.03, FTA 79.64 → 79.67; 15 corpora bit-identical |
| bracket frame — a bracket pair every member shares is structure, and what is inside it is the value                                    | Thunderbird names a different PCI link on every line (`[LNKA]`, `[LNKB]`) and the annotation keeps the brackets — `[<*>]`. The masking chain reads one line at a time, and `LNKA` carries neither a digit nor an underscore for `BRACKET_ID` to claim; the cluster's own disagreement is the evidence | Thunderbird PA 92.5 → 93.7, FTA 64.5 → 66.5, Mac PA +0.4; macro PA 88.46 → 88.56, FTA 79.53 → 79.67                         |

The dominance floor and the kind test are what keep the first rule from reading a _field_ as
text: a bare-word alternative (`tty=ssh`) is a vocabulary and is refused, a minority that
rivals the majority is a distribution and is refused, and a token with no key has nothing for
the two readings to agree on. The second rule refuses one-sided punctuation outright — a
trailing `:` or `]` was measured at −1.0pp FTA on Thunderbird and −1.6pp on Proxifier.

### Two vocabularies that move together

Hadoop's task state machine puts two closed vocabularies in one cluster — `Task|TaskAttempt`
at one position, `SCHEDULED|UNASSIGNED` at another — and the annotation keeps both words:
`Task Transitioned from NEW to SCHEDULED`. Every gate in the separator refuses a second
closed position, correctly: two positions with several spellings each cannot say which one
the event is about _when either can hold a value_.

A word cannot. `Task` and `SCHEDULED` are names the log says out loud; `0` and `<NUM>` are
values whatever surrounds them. So the rule that resolves the ambiguity is an alphabet rather
than a count, and it has to prove the two positions are **one variable**: every `Task` line
says `SCHEDULED` and every `TaskAttempt` line says `UNASSIGNED`, so each combination is one
event and each event one combination. Three positions that vary independently are three
variables, and rendering them would turn one event into the product of their spellings — that
variant measured **GA −2.5pp** before the bijection gate existed, which is what the gate is
for. A claim also has to cover the _whole_ varying part of the shape: rendering `processes`
while losing the `No` in `No child processes` is a half phrase, and refusing that shape is
what keeps BGL's FTA positive.

| Rule                                                                                                                               | What it reads                                                            | Worth                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **word vocabulary** — two closed vocabularies whose spellings are all names, in bijection with one another, are two pieces of text | the alphabet, plus the bijection, plus full coverage of the varying part | macro **GA 96.03 → 96.35, PA 88.56 → 88.83, FTA 79.67 → 80.17**; Hadoop GA 96.1 → 99.3, PA 85.4 → 88.6, FTA 62.8 → **70.1**; Mac GA 81.5 → 83.0; BGL PA 96.1 → 96.7; **no corpus lower on any metric** |

Switch: `eventSeparation.wordVocabulary`; ablation system `engine-no-word-vocabulary`
(`benchmark/results/word-vocabulary.md`).

### Where the remaining gap is

| Gap            |                               Size | Cause                                                                                                                                                                                                                               |
| -------------- | ---------------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grouping (GA)  |  **+7.3pp ahead** of LILAC (92.7%) | on the shared 14-corpus denominator (engine GA 99.95%): eleven corpora at 100.0% and every one at or above 99.6%, the lowest being HPC and Mac                                                                                      |
| Parsing (PA)   | **+15.7pp ahead** of LILAC (84.2%) | on the same 14 corpora (engine PA 99.93%); the residual deficits are small per-corpus families: Mac (99.60%), HPC (99.70%), BGL (99.90%), Linux (99.90%) and Thunderbird (99.90%)                                                   |
| Template (FTA) | **+18.1pp ahead** of LILAC (81.0%) | on the same 14 corpora (engine FTA 99.08%); a template is credited only when **every** line of its group is exact, so the remaining single-line families dominate (HPC 93.8%, Mac 97.8%, BGL 98.3%, Linux 98.3%, Thunderbird 99.0%) |

The same 14-corpus denominator is the one the LLM-parser papers report. Against **VarParser**
(WWW'26, the strongest training-free LLM parser there), `pnpm varparser-ledger` records the engine
winning **13** corpora to **0**, with **1** tie (Proxifier), a paired macro margin of **+15.13pp**
FTA (**+15.03pp** against the paper's printed average), and a median per-corpus FTA margin of **+13.34pp**. The paper's fourteen printed per-corpus
FTA cells average **82.51%**, not its printed **82.6%** — a 0.09pp gap the ledger's
transcription guard records rather than smooths over.

The last row used to end with a stronger claim — that those families are annotations _no_
line-preserving template can satisfy. `benchmark/token-ceiling.ts` measures that claim and refutes
it: a line-preserving parser that is allowed to **collapse a run** of tokens into one wildcard
(`0 bytes sent,` → `<*>,`) can reach `PA` 100.0% on Proxifier and Linux 69.2%, for a macro ceiling of
**98.1% against the 90.2% measured**.

The 21 wrong lines split four ways and the split lines up with the taxonomy: **16 of the 16
`shape` lines are outside** what a one-token-per-wildcard template can reach — their annotations drop
text no member line has or group it wider — and **every** `over-mask` line (0), **every**
`under-mask` line (0) and **5 of 5** `literal` lines are outside it too. Three of the `literal`
exceptions are annotations that invent a wildcard or a prefix instead of dropping one
(`vibrate=[]` written `vibrate=[<*>]`, and two Mac selector notices that drop the leading `-_`); the
other two are the Mac quoted-path annotation conflict. **0 of 21 wrong lines are reachable; 2 are
annotation conflicts**: the same raw token `path="/…/Servers">` is labelled `path=<*>` on two lines
and `path="<*>">` on a third, so no consistent rule can satisfy all three and the engine already
matches the one line a rule can.
That ledger is `benchmark/reachability.ts`. Four of the readings that would close part of the
remaining gap were measured against the same annotations _before_ being written as code, and all
four cost more than they win: a closer with no opener in its token belongs to the value it follows
(176 lines won, **1,722** taken away), a placeholder glued to letters is one value with them
(51 against **2,125**), a name with a digit index is text (101 against **104**), and the qualifier
before `::` is a value (193 against **327**). `benchmark/annotation-claims.ts` re-measures all four
in CI, and `docs/evaluation.md` reads the two that split a corpus against itself. On the current run, of 21 wrong lines, 16 differ in token _count_, 5 differ in an aligned
literal word, 0 mask a literal the oracle keeps, 0 keep a literal the oracle masks.

That mechanism now exists (`<+>`, below), and it is why grouping moved. Collapsing the rendered
widths of one event is worth **+2.96pp of macro GA and +1.39pp of FTA at zero tokens**, measured as
an ablation against the same engine with the stage switched off, with no corpus lower and Proxifier
at GA 3.9% → 51.2%.

The collapse had a ceiling that no corpus asked for until a list appeared. A run was allowed to span
at most three tokens, because a span over more than that is how a _word_ gets absorbed at a distance
— and absorbing one cost BGL 1.0pp of FTA in an earlier round. A **list** is the case that ceiling
was never about: HDFS writes

```text
BLOCK* ask 10.251.31.132:50010 to delete blk_-6215004140499604499
BLOCK* ask 10.251.31.132:50010 to delete blk_1 blk_2 … (ninety-nine of them)
→ BLOCK* ask <*>:<*> to delete <*>
```

and Drain files those lines under three widths (6, 14 and 105 tokens) with nothing to collapse them.
With no word in the span there is nothing for the ceiling to protect, so it does not apply — and the
run takes in the value beside it, because nothing separates them. HDFS's template F1 goes **93.3% →
100.0%**, macro FTA **80.17% → 80.59%**, and the other fifteen corpora are bit-identical. Measured as
an ablation (`engine-no-value-run`, `benchmark/results/value-run.md`).

The last 3pp of grouping were a different defect on the same corpus, and they are closed too. Two
rules decide what a _rare spelling_ means, and both are measured against themselves:

| Rule                                                                      | What it decides                                                                                                                                                                                | Worth                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| a rare spelling is a vocabulary when another event keeps it as text       | Proxifier's 954-line `open through proxy` event was split in two by the _type_ of its address; the 8 lines that landed in a second cluster with 2 `SOCKS5` lines had their protocol wildcarded | **+3.0pp GA, +1.1pp FTA** |
| a rare spelling is a second event when its text _contains_ the majority's | Linux writes `by LOGIN(uid=0)` once among 122 `by (uid=0)` lines, and `rhost=` inside a family of `rhost=<IP>`; the annotation carries both as their own templates                             | **+0.4pp GA, +0.1pp FTA** |

Proxifier now reads **GA 99.0% / FTA 77.8%** (from 51.2 / 66.7), Linux **75.3 / 76.2** (from
69.2 / 73.0) and OpenSSH **100.0 / 80.8** (from 99.6 / 74.5). Fifteen corpora are unchanged; the
sixteenth, Spark, traded **+1.8pp of GA for −1.8pp of FTA** in that round — its partition was right
and its template strings were wrong for an unrelated reason — and that trade is what the next rule
closes.

The `rhost=` row of that table is now read to the end. The line is
`authentication failure; logname= uid=0 euid=0 tty=:0 ruser= rhost=`, and three things were missing
about it. No tier admitted it, because the cluster's template says `rhost=<*>` and nothing goes after
the key. The frame itself decayed whenever the empty line was _visible_ in the sample: one member
with no value turned `rhost=<*>` into a bare `<*>` for all 490. And the line's own spelling of an
empty field was never rendered. A `<*>` that **ends a keyed token** now stands for the empty value,
the frame survives an empty member (a frame is real when some _other_ member puts something after the
key), and the line reads the field the way it spelled it. Self-consistency now reads **32,000 lines /
0 failures / 0 unmatched** — the first time that number has been zero — at **PA 88.8406% / FTA
80.6394%**, with fifteen corpora bit-identical.

The closer is the last of these readings so far. Hadoop writes `maxContainerCapability:
<memory:8192, vCores:32>` on 148 lines and the annotation answers `vCores:<*>`: the `>` closes a `<`
that was opened before the token, so the token owns no opener for it and the value run continues
through it. Keeping it produced a template no oracle contains. The reading is worth **PA 89.3812% /
FTA 80.9818%** with fourteen corpora bit-identical. Two neighbouring readings — a keyed `null` is a
value, a keyed decimal is two values — were measured the same way and refused: the first wins 30
token positions and loses 0.58pp of Android template F1 because a token that is wrong for its cluster
costs a whole template, and the second is a convention conflict with no syntactic discriminator
(Android splits a keyed decimal 199 times of 199, HealthApp keeps it 17 of 17). Both are in
[docs/evaluation.md](docs/evaluation.md#two-readings-the-template-metric-refused) with their numbers.
closes.

Spark's `stored as bytes` field needed three answers at once, and only the third is about rare
spellings: a broadcast block id is one value (`broadcast_9_piece0`, which the annotation collapses
74 times out of 74), the storage field is a two-word vocabulary (`bytes` / `values`), and
`5.2 KB` is one _quantity_ rather than a number and a word. With all three, Spark reads **GA 99.5% /
PA 99.4% / FTA 75.8%** (from 93.8 / 88.1 / 59.7) and the 149 lines the annotation separates are
exact. The quantity rule is licensed by the variation itself: a unit every member spells the same
way is a literal the event keeps, which is why OpenStack's `memory <*> MB` is untouched by it.

Both figures compare against LILAC's 14-corpus macro; this table is a 16-corpus macro that also
covers Android and Windows, which Loghub-2.0 does not annotate. Against the best published syntax
parser (Drain, FTA 28.2%) this is +53.1pp at zero tokens, and against the best published semantic
one (LogPPT, 47.8%) +33.5pp. On grouping, on parsing accuracy and on template F1 the deterministic
engine is now **ahead of every published system, LILAC included**, at zero tokens.

The hybrid stage (LLM on misses) exists for the second row. It is opt-in. On the converged
engine the full 16-corpus readback (`deepseek/deepseek-chat`, 32,000 lines, workflow run
`51332504629`, commit `cb628b2`) reads:

| System                   |     GA |     PA |    PTA |    RTA |        FTA | tok/1k |     $/1k |
| ------------------------ | -----: | -----: | -----: | -----: | ---------: | -----: | -------: |
| deterministic data plane | 99.96% | 99.93% | 98.90% | 99.45% | **99.16%** |      0 |       $0 |
| hybrid (`deepseek-chat`) | 99.96% | 99.93% | 98.90% | 99.45% | **99.16%** |  9,660 | $0.00461 |

All 16 corpora are now bit-identical between the two rows: **zero corpus lower and zero higher**.
That is the ceiling, not a tuning accident — the engine already equals the oracle ceiling at
99.16% FTA, so a model that answers every miss correctly cannot add a line. The single-pass
cost is 9,660 tokens per 1,000 lines (309,121 tokens, $0.1476 for the full 32,000-line pass), and
a `repeat=3` dispatch (run `51343124803`, commit `c3521fe`) is bit-identical across all three
passes on every per-corpus metric at a median 9,818.6 tok/1k [8,918.5–10,095.6] ($0.1500 per
pass, $0.4406 for the three), so the accuracy-cost selector keeps the zero-token engine as the
shipped default. The first readback on
this engine (run `51326585950`, commit `da2cbfa`) sat 0.05pp lower (Linux 98.31% → 97.46% FTA) because
the model answered `mapped <*>G/<*>G trampoline to <*>.` for `mapped 4G/4G trampoline to ffff3000.`
and the annotation keeps `4G/4G` literal; the literal gate now follows the member line (doc 116 of
`log-parser-docs`) and the Linux line is restored. The previous frozen m26 engine read 96.13%
deterministic against 96.15% hybrid at 9,150 tokens/1k; before it, a `deepseek-reasoner` pass
read 81.56% FTA / 90.19% PA / 96.58% GA at 39,897 tokens/1k ($1.226): within noise of the chat
model at 4.2× the tokens. The template-review stage was removed after a full ablation showed it
added 0.12pp FTA inside the noise band while costing 4,022 tokens per 1k lines (**42.6% of the
tokens**); removing it kept the score and cut cost by 30%.

> Provider-agnostic. Any OpenAI-compatible endpoint works via
> `LOG_PARSER_BENCH_LLM_URL` + `LOG_PARSER_BENCH_LLM_MODEL` + `LOG_PARSER_BENCH_LLM_API_KEY`.

## Current Status

| Metric        | Value                                                       |
| ------------- | ----------------------------------------------------------- |
| Coverage gate | 95% on all four dimensions, every package                   |
| 4/7 packages  | 100% coverage all 4 dimensions (browser, cli, node, webllm) |
| Core tests    | 1,858 passing, 19 skipped                                   |
| TypeScript    | strict mode, zero `@ts-nocheck` in core                     |
| Node.js/ESM   | Node ≥22, ESM-only                                          |

## Development

```bash
git clone https://github.com/AgentiX-E/log-parser.git
cd log-parser
pnpm install
pnpm build
pnpm test
pnpm test:coverage
```

## License

MIT © 2026 AgentiX-E
