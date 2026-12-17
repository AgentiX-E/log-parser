# @agentix-e/log-parser-node

> Node.js I/O adapters for the log-parser framework -- filesystem streaming, stdin, and persistence providers.

[![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-node?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-node)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/AgentiX-E/log-parser/blob/main/LICENSE)

## Overview

`@agentix-e/log-parser-node` provides Node.js-specific I/O adapters for ingesting log data into the log-parser pipeline. It streams large files line-by-line (without loading them into memory), reads from stdin for pipe workflows, and persists pipeline state to disk or memory via providers that implement the core `IPersistenceProvider` contract.

Combine with `@agentix-e/log-parser-core` for the parsing engine and `@agentix-e/log-parser-llm` for LLM-enhanced parsing.

## Installation

```bash
npm install @agentix-e/log-parser-node @agentix-e/log-parser-core
```

## Quick Start

### Streaming from a File

```typescript
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline();

// Stream a 2GB log file line-by-line -- never loads the full file into memory
for await (const line of NodeStreamAdapter.fromFile('/var/log/nginx/access.log')) {
  const result = pipeline.parse(line);
  console.log(result.template);
}

console.log(pipeline.stats);
// { totalProcessed: 1250000, templateCount: 47, ... }
```

### Reading from stdin

```typescript
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline();

// Pipe logs directly: cat app.log | node parser.mjs
for await (const line of NodeStreamAdapter.fromStdin()) {
  pipeline.parse(line);
}
```

### With Syslog Adapter

```typescript
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';
import { LogParserPipeline, SyslogAdapter } from '@agentix-e/log-parser-core';

const pipeline = new LogParserPipeline({ adapter: new SyslogAdapter() });

for await (const line of NodeStreamAdapter.fromFile('/var/log/syslog')) {
  // The pipeline extracts the payload through its configured adapter; pass the raw line.
  const result = pipeline.parse(line);
  console.log(result.template);
}
```

### Processing Multiple Large Files in Parallel

```typescript
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';
import { LogParserPipeline } from '@agentix-e/log-parser-core';

async function processFiles(filePaths: string[]) {
  const pipelines = filePaths.map(() => new LogParserPipeline());
  const readers = filePaths.map((fp) => NodeStreamAdapter.fromFile(fp));

  // Process each file independently
  const tasks = readers.map(async (reader, i) => {
    for await (const line of reader) {
      pipelines[i].parse(line);
    }
    return pipelines[i].stats;
  });

  const allStats = await Promise.all(tasks);
  const totalProcessed = allStats.reduce((sum, s) => sum + s.totalProcessed, 0);
  console.log(`Processed ${totalProcessed} log lines across ${filePaths.length} files`);
}

await processFiles(['/var/log/app1.log', '/var/log/app2.log', '/var/log/app3.log']);
```

## API Reference

### `NodeStreamAdapter`

| Method | Description |
|--------|-------------|
| `fromFile(filePath: string)` | Returns an `AsyncIterable<string>` that streams a file line-by-line using `readline`. Skips empty lines. |
| `fromStdin()` | Returns an `AsyncIterable<string>` that streams from `process.stdin`. Ideal for shell pipe workflows. |

**Key characteristics:**
- **Streaming** -- uses Node.js `createReadStream` and `readline` under the hood, never buffers the entire file
- **Line filtering** -- automatically skips blank lines
- **Encoding** -- defaults to UTF-8, configurable via the underlying stream options
- **Memory** -- constant memory usage regardless of file size

### Persistence Providers

Zero-dependency implementations of the core `IPersistenceProvider` contract, using only `node:fs` / `node:path`:

```typescript
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { FilePersistence, MemoryPersistence } from '@agentix-e/log-parser-node';

const pipeline = new LogParserPipeline({ persistence: new FilePersistence('/var/lib/myapp/state.bin') });
await pipeline.restore();   // no-op on a cold start (no file yet)
pipeline.parse('ERROR connection refused');
await pipeline.persist();   // creates parent dirs and writes the snapshot
```

| Provider         | Backend                | Use case                                    |
| ---------------- | ---------------------- | ------------------------------------------- |
| `FilePersistence` | Local filesystem       | Durable single-node state, cold-start resume |
| `MemoryPersistence` | In-process memory    | Tests, transient sessions, reference impl    |

`FilePersistence` returns `null` when the snapshot file is absent (normal cold start) and replaces snapshots atomically (temporary file beside the target, then rename), so a crash or failed write never leaves a partial snapshot behind. Both providers are structurally compatible with drain-ts `PersistenceHandler`. For remote stores, implement `IPersistenceProvider` directly (async `saveState`/`loadState`).

## Related Packages

| Package | Purpose |
|---------|---------|
| `@agentix-e/log-parser-core` | Core parsing engine (required) |
| `@agentix-e/log-parser-llm` | Add LLM enhancement to parsing |
| `@agentix-e/log-parser-server` | Expose parsing as a REST API |
| `@agentix-e/log-parser-cli` | Command-line interface (uses this package internally) |

## License

MIT
