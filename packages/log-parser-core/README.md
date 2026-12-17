# @agentix-e/log-parser-core

> Core interfaces, pipeline engine, and built-in TF-IDF fallback for the log-parser framework -- platform-agnostic, runs on Node.js, Browser, Deno, and Bun.

[![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-core?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-core)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/AgentiX-E/log-parser/blob/master/LICENSE)

## Overview

`@agentix-e/log-parser-core` is the engine room of the log-parser framework. It composes the **data plane** (drain-ts), optional **control plane** (LLM), and built-in **TF-IDF embedding fallback** into a single `LogParserPipeline` entry point. All other packages (node, browser, llm, webllm, server, cli) depend on this package.

The package is **platform-agnostic** -- it has zero Node.js or browser-specific APIs. It only defines abstract interfaces (`ILLMProvider`, `IEmbeddingProvider`, `IPersistenceProvider`) and ships concrete implementations for everything except LLM backends and storage engines. The persistence contract is structurally compatible with drain-ts `PersistenceHandler`, so any existing drain-ts handler works unchanged, while host-supplied remote (Postgres/Redis/S3) or embedded (file/IndexedDB/memory) stores are likewise accepted.

**Key capabilities:**

- **DrainDataPlane** -- wraps `@agentix-e/drain-ts` for statistical log parsing at 50K+ logs/sec
- **DI-driven architecture** -- inject an `ILLMProvider` for LLM-enhanced parsing, or leave it undefined for pure Drain mode
- **Multi-language tokenizer** -- auto-detects the language with `franc-min` and routes to a per-language tokenizer; Chinese segmentation uses `nodejieba` when the host provides a working binding and degrades to a whitespace split otherwise (`getBackend()` reports which one is active)
- **Variable type classifier** -- regex-based recognition of 10 variable categories (IP, NUM, HEX, UUID, EMAIL, TIMESTAMP, PATH, URL, HOSTNAME, GENERIC) with zero LLM calls
- **Control plane** -- MissAccumulator, DBSCAN partitioning, DPP sampling, SelfReflectionLoop, and ModelRouter for cost-optimized LLM workflows
- **Granularity Distance + HITL** -- Needleman-Wunsch alignment with 32-sample human-in-the-loop calibration
- **ConfigAutoTuner + WeeklyReplay** -- staged grid search over 69 config variants and weekly concept-drift detection
- **AdaptiveTemplateCache** -- trie tree with hit-frequency sorting, time decay, and LRU eviction

## Installation

```bash
npm install @agentix-e/log-parser-core
```

`franc-min` is installed automatically. Chinese word segmentation can be upgraded
from the built-in whitespace split to jieba by adding the native addon to your app:

```bash
npm install nodejieba
```

The addon is optional on purpose: it needs a compiled binary, and a package that
hard-depends on it fails to install on hosts without a toolchain. If it is absent, or
present without a usable binary, the tokenizer falls back and `getBackend()` reports
`'fallback'`.

## Quick Start

### Pure Drain (zero LLM, zero network)

```typescript
import { LogParserPipeline } from '@agentix-e/log-parser-core';

// Create a pipeline with no LLM -- uses drain-ts exclusively
const pipeline = new LogParserPipeline();

// Parse individual log lines
const result1 = pipeline.parse('ERROR Connection refused on port 5432');
const result2 = pipeline.parse('ERROR Connection refused on port 8080');

console.log(result1.template); // "ERROR Connection refused on port <NUM>"
console.log(result1.source); // "drain-loose" (the first line creates the event)
console.log(result2.source); // "drain-strict" (later lines join it)

// Parse a batch
const batch = ['User alice logged in from 192.168.1.100', 'User bob logged in from 10.0.0.5'];
const batchResults = pipeline.parseBatch(batch);

console.log(pipeline.stats);
// { totalProcessed: 4, templateCount: 2, drainMisses: 2, ... }
```

### With LLM Enhancement (DI injection)

```typescript
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

const llm = new OpenAICompatibleProvider({
  provider: 'ollama',
  model: 'qwen2.5:7b',
});

const pipeline = new LogParserPipeline({ llmProvider: llm });

// When drain-ts misses, the control plane kicks in with LLM refinement
const result = pipeline.parse('Unusual event: user_7a3f triggered alert threshold_42');
console.log(result.template); // "Unusual event: <*> triggered alert threshold_<*>"
console.log(result.source); // "llm-extracted" (when the model resolved a miss)
```

### Built-in TF-IDF Embedding

```typescript
import { LogParserPipeline, TfIdfVectorizer } from '@agentix-e/log-parser-core';

// TF-IDF is the default when no IEmbeddingProvider is injected -- zero config
const pipeline = new LogParserPipeline();

// Or use it standalone for custom clustering
const vectorizer = new TfIdfVectorizer();
const vectors = vectorizer.fitTransform([
  'Connection refused on port 5432',
  'Connection refused on port 8080',
  'File not found: /etc/config.yaml',
]);

import { cosineSimilarity } from '@agentix-e/log-parser-core';
const sim = cosineSimilarity(vectors[0], vectors[1]);
console.log(sim); // ~0.82 -- very similar (same template, different port)
```

## API Reference

### `LogParserPipeline`

| Method                          | Description                                       |
| ------------------------------- | ------------------------------------------------- |
| `parse(log: string)`            | Parse a single log line, returns `LogParseResult` |
| `parseBatch(logs: string[])`    | Parse multiple log lines in batch                 |
| `calibrateGranularity(samples)` | HITL calibration with 32 labeled samples          |
| `stats`                         | Current pipeline statistics (`PipelineStats`)     |
| `persist()`                     | Persist full state through the injected provider  |
| `restore()`                     | Restore state from the injected provider          |
| `LogParserPipeline.restored(c)` | Async factory: construct and restore before return |
| `dispose()`                     | Release resources (LLM connections, caches)       |

### Persistence

Core defines `IPersistenceProvider` only; concrete stores are injected by the host:

```typescript
import { LogParserPipeline, type IPersistenceProvider } from '@agentix-e/log-parser-core';

class MyStore implements IPersistenceProvider {
  saveState(state: Uint8Array): void | Promise<void> { /* file, IndexedDB, Postgres, Redis, S3 ... */ }
  loadState(): Uint8Array | null | Promise<Uint8Array | null> { /* ... */ }
}

const pipeline = new LogParserPipeline({ persistence: new MyStore() });
await pipeline.restore();      // resume a prior session (no-op if none)
pipeline.parse('ERROR disk full');
await pipeline.persist();      // drain + templates + counters + ledger
```

`persist()` / `restore()` are safe no-ops when no provider is injected, so the default path pays nothing. Both accept sync and async providers; use `LogParserPipeline.restored(config)` to load remote state before the pipeline is returned. Ready-made providers ship in `@agentix-e/log-parser-node` (`FilePersistence`, `MemoryPersistence`) and `@agentix-e/log-parser-browser` (`IndexedDBPersistence`). The contract is structurally identical to drain-ts `PersistenceHandler`, so existing drain-ts handlers work with no adapter.

### `DrainDataPlane`

Direct access to the underlying drain-ts engine. Supports `Drain` and `JaccardDrain` engines, extended masking (hostname, hex, UUID), AEL similarity merging, and adjacent fusion.

### `VariableTypeClassifier`

```typescript
import { VariableTypeClassifier } from '@agentix-e/log-parser-core';

const classifier = new VariableTypeClassifier();
const result = classifier.classify('192.168.1.100');
console.log(result.type); // "IP"

const result2 = classifier.classify('/var/log/nginx/access.log');
console.log(result2.type); // "PATH"
```

Recognized types: `IP`, `NUM`, `HEX`, `UUID`, `EMAIL`, `TIMESTAMP`, `PATH`, `URL`, `HOSTNAME`, `GENERIC`.

### `GranularityDistance`

```typescript
import { GranularityDistance } from '@agentix-e/log-parser-core';

const gd = new GranularityDistance();
const distance = gd.compute(
  ['Connection', 'refused', 'on', 'port', '<*>'],
  ['Connection', 'refused', 'on', 'port', '5432'],
  { preference: 'balanced' },
);
console.log(distance); // 0.1 -- one variable penalty (0.5) over five positions
```

### `Evaluator`

Faithful port of the TA-Eval-Rep scoring suite used by Loghub-2.0. Computes GA, FGA, PA, PTA, RTA, FTA, and an informational NED metric.

### `ConfigAutoTuner`

```typescript
import { ConfigAutoTuner, LogParserPipeline } from '@agentix-e/log-parser-core';

const tuner = new ConfigAutoTuner({
  logs: myLogLines,
  groundTruth: myTemplates,
});

const result = await tuner.tune({ maxIterations: 69 });
console.log(result.bestConfig); // optimal DrainDataPlaneConfig
console.log(result.bestPta); // e.g., 0.902
```

### `WeeklyReplay`

```typescript
import { WeeklyReplay } from '@agentix-e/log-parser-core';

const replay = new WeeklyReplay(previousConfig, { maxIterations: 80 });
const result = await replay.run(myLogLines, myTemplates);
console.log(result.ptaDelta); // PTA improvement over the previous config
console.log(result.changed); // true if PTA or GA improved by more than 0.1pp
console.log(result.configJSON); // deployable configuration
```

## Related Packages

| Package                         | Purpose                                                              |
| ------------------------------- | -------------------------------------------------------------------- |
| `@agentix-e/log-parser-llm`     | OpenAI-compatible LLM provider (Ollama, OpenAI, DeepSeek, Anthropic) |
| `@agentix-e/log-parser-webllm`  | Browser-local LLM via WebGPU (zero server, zero API key)             |
| `@agentix-e/log-parser-node`    | Node.js filesystem streaming, stdin, and persistence providers       |
| `@agentix-e/log-parser-browser` | Browser FileReader, Drag & Drop, IndexedDB, Web Workers              |
| `@agentix-e/log-parser-server`  | Fastify REST API server with OpenTelemetry                           |
| `@agentix-e/log-parser-cli`     | Commander CLI for parsing logs from files and stdin                  |

## License

MIT
