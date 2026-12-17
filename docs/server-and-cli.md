# Serving and scripting

Two ways to use the parser without writing a program: an HTTP server and a CLI. Both wrap the same
`LogParserPipeline`, so a line parsed by either produces the template the library would produce.

## The server

```ts
import { createServer } from '@agentix-e/log-parser-server';

const server = await createServer({ port: 3000, host: '127.0.0.1' });
await server.start();
// later
await server.stop();
```

`createServer` accepts an existing `pipeline`, which is how you keep templates across requests from
a process that already parsed a file:

```ts
const pipeline = new LogParserPipeline();
const server = await createServer({ pipeline });
```

### Endpoints

| Method | Path                  | Body                                                           | Answers                                               |
| ------ | --------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| `POST` | `/api/v1/parse`       | `{ "log": "..." }` or `{ "logs": ["...", "..."] }`             | `{ results: [...] }`, one entry per line              |
| `POST` | `/api/v1/parse/batch` | `{ "logs": ["...", "..."] }`                                   | `{ results: [...] }` from one batched call            |
| `GET`  | `/api/v1/templates`   | —                                                              | `{ templateCount: n }`                                |
| `POST` | `/api/v1/calibrate`   | `{ "samples": [{ "log": "...", "expectedTemplate": "..." }] }` | `{ calibrated: true, samplesProcessed: n }`           |
| `GET`  | `/api/v1/stats`       | —                                                              | the full `PipelineStats`                              |
| `GET`  | `/api/v1/metrics`     | —                                                              | the counters as a **JSON** object                     |
| `GET`  | `/metrics`            | —                                                              | the counters in **Prometheus text exposition** format |
| `GET`  | `/api/v1/health`      | —                                                              | `{ status, uptime, version }`                         |

`/api/v1/parse` answers `400` when the body carries neither `log` nor `logs`, and `500` with
`{ error, detail }` when a line cannot be parsed. JSON types are validated, not coerced: a numeric
`log`, a scalar `logs`, or a non-string entry in `logs` is a `400` rather than being silently
stringified or wrapped. Batch endpoints take the same shape.

```bash
curl -s localhost:3000/api/v1/parse \
  -H 'content-type: application/json' \
  -d '{"logs":["2024-01-01 00:00:01 INFO  GET /health 200","2024-01-01 00:00:02 INFO  GET /health 200"]}'
```

### Two metric endpoints, because they answer two different readers

`/api/v1/metrics` returns JSON, which is what a dashboard or a script wants. `/metrics` returns the
text exposition format, which is what a Prometheus scrape _can_ read — a collector parsing a JSON
body reports a parse error rather than a metric, so one endpoint cannot serve both.

```yaml
# prometheus.yml
scrape_configs:
  - job_name: log-parser
    scrape_interval: 15s
    static_configs:
      - targets: ['localhost:3000']
```

```
# HELP log_parser_logs_total Log lines parsed since the process started.
# TYPE log_parser_logs_total counter
log_parser_logs_total 120
# HELP log_parser_templates Templates currently held in memory.
# TYPE log_parser_templates gauge
log_parser_templates 4
```

Nine samples are exported: six counters (`logs`, `drain_hits`, `drain_misses`, `cache_hits`,
`llm_calls`, `llm_tokens`) and three gauges (`templates`, `cache_hit_rate`,
`tokens_per_thousand_lines`). A value that is not finite is omitted
rather than written as `NaN`, so "this process did not report it" stays distinguishable from "it
was zero". `renderPrometheusMetrics` is exported if you would rather mount the format on your own
router.

The server installs `SIGTERM`/`SIGINT` handlers once per process, so a platform that stops the
container closes the listener instead of being killed with it.

## The CLI

```bash
npx @agentix-e/log-parser-cli parse -i /var/log/nginx/access.log
cat app.log | npx @agentix-e/log-parser-cli parse
npx @agentix-e/log-parser-cli parse -i app.log --adapter json
npx @agentix-e/log-parser-cli stats -i app.log
```

`parse` prints one JSON object per line — `{ logId, template, source }` — so the output is a stream
you can pipe into `jq`, a file, or another process. `stats` prints the final `PipelineStats` object
as indented JSON.

| Flag                   | Commands         | Values                               | Default |
| ---------------------- | ---------------- | ------------------------------------ | ------- |
| `-i, --input <file>`   | `parse`, `stats` | path to a log file, or `-` for stdin | stdin   |
| `-a, --adapter <type>` | `parse`, `stats` | `auto`, `syslog`, `apache`, `json`   | `auto`  |

`auto` inspects each line and picks an adapter; naming one skips that decision and is the faster
path for a file you already know. An unrecognized name fails with a non-zero exit instead of
falling back to `auto`, so a typo in a script does not silently change how the file is parsed.

There is no `--format` flag: output is JSON, always, because a table is a rendering decision and a
shell can make it (`| jq -r '.template'`). Piping to `jq` keeps the parser responsible for parsing.

## Which one to reach for

| You want                         | Use                                                              |
| -------------------------------- | ---------------------------------------------------------------- |
| a one-off look at a file         | the CLI                                                          |
| a stream into another tool       | the CLI, piped                                                   |
| templates shared across requests | the server with an injected pipeline                             |
| counters on a dashboard          | `GET /api/v1/metrics` (JSON)                                     |
| counters in Prometheus           | `GET /metrics`                                                   |
| no process at all                | `LogParserPipeline` directly — see [Quickstart](./quickstart.md) |
