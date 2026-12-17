# @agentix-e/log-parser-server

> REST API server for the log-parser framework -- built on Fastify with OpenTelemetry instrumentation, graceful shutdown, and Docker-ready deployment.

[![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-server?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-server)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/AgentiX-E/log-parser/blob/master/LICENSE)

## Overview

`@agentix-e/log-parser-server` wraps the log-parser pipeline in a production-ready **Fastify** REST API server. It provides endpoints for parsing logs, retrieving templates, HITL granularity calibration, statistics, and health checks. Includes OpenTelemetry tracing instrumentation, graceful shutdown handling (SIGTERM/SIGINT), and is designed to run in Docker and Kubernetes.

## Installation

```bash
npm install @agentix-e/log-parser-server fastify pino
```

## Quick Start

### Minimal Server

```typescript
import { createServer } from '@agentix-e/log-parser-server';

const server = await createServer({ port: 3000 });
await server.start();

console.log('Log parser API running on http://localhost:3000');
// Stop gracefully:
// await server.stop();
```

### With LLM Enhancement

```typescript
import { createServer } from '@agentix-e/log-parser-server';
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

const llm = new OpenAICompatibleProvider({
  provider: 'deepseek',
  model: 'deepseek-chat',
  apiKey: process.env.DEEPSEEK_API_KEY,
});

const pipeline = new LogParserPipeline({ llmProvider: llm });
const server = await createServer({ pipeline, port: 3000, host: '0.0.0.0' });
await server.start();
```

### Docker Deployment

```dockerfile
# Dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --prod
COPY server-entry.mjs ./
EXPOSE 3000
CMD ["node", "server-entry.mjs"]
```

```typescript
// server-entry.mjs
import { createServer } from '@agentix-e/log-parser-server';

const server = await createServer({
  port: parseInt(process.env.PORT ?? '3000'),
  host: process.env.HOST ?? '0.0.0.0',
});
await server.start();
```

```bash
docker build -t log-parser-server .
docker run -p 3000:3000 log-parser-server
```

## API Endpoints

### `POST /api/v1/parse`

Parse a single log line or a batch of log lines.

**Request:**
```json
{
  "log": "2025-01-15 08:32:11 ERROR Connection refused on port 5432"
}
```

**Response (200):**
```json
{
  "results": [
    {
      "logId": "0",
      "template": "<NUM>-<NUM>-<NUM> <NUM>:<NUM>:<NUM> ERROR Connection refused on port <NUM>",
      "abstractTemplate": "<*>-<*>-<*> <*>:<*>:<*> ERROR Connection refused on port <*>",
      "templateId": 1,
      "parameters": [{ "value": "5432", "maskName": "NUM" }],
      "source": "drain-loose",
      "traceId": "6f1c2a4e8b3d9a10c5e7f2b4d6a8c0e1",
      "parseDurationMs": 0.12
    }
  ]
}
```

**Batch request:**
```json
{
  "logs": [
    "ERROR Connection refused on port 5432",
    "ERROR Connection refused on port 8080",
    "WARN Disk usage at 85%"
  ]
}
```

**Error (400):**
```json
{ "error": "Provide \"log\" or \"logs\"" }
```

---

### `POST /api/v1/parse/batch`

Optimized batch parsing via `parseBatch()` for throughput.

**Request:**
```json
{
  "logs": ["line 1", "line 2", "..."]
}
```

**Response (200):**
```json
{
  "results": [ /* array of LogParseResult */ ]
}
```

---

### `GET /api/v1/templates`

Return the current template count in the pipeline.

**Response (200):**
```json
{ "templateCount": 47 }
```

---

### `POST /api/v1/calibrate`

Human-in-the-loop granularity calibration with labeled samples.

**Request:**
```json
{
  "samples": [
    {
      "log": "Connection refused on port 5432",
      "expectedTemplate": "Connection refused on port <NUM>"
    },
    {
      "log": "User alice logged in from 192.168.1.100",
      "expectedTemplate": "User <*> logged in from <IP>"
    }
  ]
}
```

**Response (200):**
```json
{ "calibrated": true, "samplesProcessed": 2 }
```

---

### `GET /api/v1/stats`

Return full pipeline statistics.

**Response (200):** the full `PipelineStats` object, for example:
```json
{
  "totalProcessed": 1250000,
  "drainHits": 1249970,
  "drainMisses": 30,
  "cacheHits": 0,
  "looseMatches": 0,
  "llmCalls": 5,
  "llmTokensConsumed": 1820,
  "templateCount": 47,
  "cacheHitRate": 0,
  "tokensPerThousandLines": 0.001456,
  "costPerThousandLinesUsd": null,
  "batches": 1,
  "providerErrors": 0,
  "budgetExhausted": 0
}
```

---

### `GET /api/v1/metrics`

The pipeline counters as a JSON object. All nine counters the Prometheus endpoint
exports are present: `log_parser_logs_total`, `log_parser_drain_hits`,
`log_parser_drain_misses`, `log_parser_cache_hits`, `log_parser_llm_calls`,
`log_parser_llm_tokens`, `log_parser_template_count`, `log_parser_cache_hit_rate`
and `log_parser_tokens_per_thousand_lines`.

---

### `GET /metrics`

The same counters in Prometheus text exposition format (`text/plain; version=0.0.4`),
for a Prometheus scrape. Counters carry the `_total` suffix
(`log_parser_logs_total`, `log_parser_drain_hits_total`, ...); gauges do not
(`log_parser_templates`, `log_parser_cache_hit_rate`,
`log_parser_tokens_per_thousand_lines`). Non-finite values are omitted rather than
emitted as `NaN`.

---

### `GET /api/v1/health`

Health check endpoint.

**Response (200):**
```json
{ "status": "ok", "uptime": 43200000, "version": "1.2.0" }
```

## API Reference

### `createServer(config?)`

| Parameter | Type | Required | Default | Description |
|-----------|------|:---:|---------|-------------|
| `port` | `number` | No | `3000` | Server listen port |
| `host` | `string` | No | `'0.0.0.0'` | Server listen host |
| `pipeline` | `LogParserPipeline` | No | `new LogParserPipeline()` | Pre-configured pipeline instance |

Returns `Promise<ServerInstance>`:

| Method | Description |
|--------|-------------|
| `start()` | Start the Fastify server. Resolves when listening. |
| `stop()` | Graceful shutdown -- closes connections, flushes logs. |
| `fastify` | The underlying Fastify instance for custom middleware/plugins. |

### `instrumentPipeline(pipeline)`

Wraps a pipeline with OpenTelemetry tracing:

```typescript
import { instrumentPipeline, tracer } from '@agentix-e/log-parser-server';

const instrumented = instrumentPipeline(pipeline);
// All parse() calls are now traced with OpenTelemetry spans
```

### Graceful Shutdown

The server automatically registers `SIGTERM` and `SIGINT` handlers. On receiving a termination signal, it calls `fastify.close()` and exits cleanly. This is compatible with Docker stop, Kubernetes pod termination, and process managers.

## Related Packages

| Package | Purpose |
|---------|---------|
| `@agentix-e/log-parser-core` | Core pipeline engine (required) |
| `@agentix-e/log-parser-llm` | Add LLM enhancement to the server pipeline |
| `@agentix-e/log-parser-node` | Node.js I/O adapters (included as dependency) |
| `@agentix-e/log-parser-cli` | CLI alternative for one-shot parsing |

## License

MIT
