import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createRequire } from 'node:module';
import { LogParserPipeline } from '@agentix-e/log-parser-core';
import { PROMETHEUS_CONTENT_TYPE, renderPrometheusMetrics } from './metrics.js';
import { instrumentPipeline } from './telemetry.js';

/** The shipped package version, read once from the manifest next to dist/. */
const { version: PACKAGE_VERSION } = createRequire(import.meta.url)('../package.json') as {
  version: string;
};

// Module-level signal handler state — ensures handlers are registered once
// across multiple createServer() calls (critical for test suites).
let sigHandlersRegistered = false;
const registeredFastifyRefs = new Set<FastifyInstance>();

function registerGlobalShutdown(fastify: FastifyInstance): void {
  if (sigHandlersRegistered) {
    registeredFastifyRefs.add(fastify);
    return;
  }
  sigHandlersRegistered = true;
  registeredFastifyRefs.add(fastify);

  const shutdown = async () => {
    for (const instance of registeredFastifyRefs) {
      try {
        await instance.close();
      } catch {
        // Best-effort cleanup
      }
    }
    process.exit(0);
  };

  process.once('SIGTERM', () => {
    void shutdown();
  });
  process.once('SIGINT', () => {
    void shutdown();
  });
}

function unregisterFromShutdown(fastify: FastifyInstance): void {
  registeredFastifyRefs.delete(fastify);
}

/**
 * Configuration for the log-parser REST API server.
 */
export interface ServerConfig {
  readonly port?: number;
  readonly host?: string;
  readonly pipeline?: LogParserPipeline;
}

/**
 * Represents a running server instance with start/stop controls.
 */
export interface ServerInstance {
  readonly fastify: FastifyInstance;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Create a Fastify REST API server for the log-parser pipeline.
 *
 * Provides eight endpoints:
 * - POST /api/v1/parse
 * - POST /api/v1/parse/batch
 * - GET /api/v1/templates
 * - POST /api/v1/calibrate
 * - GET /api/v1/stats
 * - GET /api/v1/metrics — the same counters as JSON
 * - GET /metrics — the same counters in Prometheus text exposition format
 * - GET /api/v1/health
 */
export async function createServer(config: ServerConfig = {}): Promise<ServerInstance> {
  // Validate JSON socket types rather than coercing them: without this Fastify's
  // default AJV setup turns `{"log": 123}` into `"123"` and `{"logs": "x"}` into
  // `["x"]`, answering 200 for requests the schema says are invalid.
  const fastify = Fastify({ logger: true, ajv: { customOptions: { coerceTypes: false } } });
  const pipeline = config.pipeline ?? new LogParserPipeline();
  const instrumented = instrumentPipeline(pipeline);
  const startTime = Date.now();

  // POST /api/v1/parse — parse a single log or batch of logs
  fastify.post(
    '/api/v1/parse',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            log: { type: 'string' },
            logs: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as { log?: string; logs?: string[] };
      if (typeof body.log === 'string') {
        try {
          return { results: [instrumented.parse(body.log)] };
        } catch (err) {
          return reply.status(500).send({ error: 'Parse failed', detail: String(err) });
        }
      }
      if (Array.isArray(body.logs)) {
        try {
          return { results: body.logs.map((l) => instrumented.parse(l)) };
        } catch (err) {
          return reply.status(500).send({ error: 'Parse failed', detail: String(err) });
        }
      }
      return reply.status(400).send({ error: 'Provide "log" or "logs"' });
    },
  );

  // POST /api/v1/parse/batch — efficient batch parsing via parseBatch()
  fastify.post(
    '/api/v1/parse/batch',
    {
      schema: {
        body: {
          type: 'object',
          required: ['logs'],
          properties: {
            logs: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as { logs: string[] };
      try {
        return { results: pipeline.parseBatch(body.logs) };
      } catch (err) {
        return reply.status(500).send({ error: 'Batch parse failed', detail: String(err) });
      }
    },
  );

  // GET /api/v1/templates — return current template count
  fastify.get('/api/v1/templates', async () => {
    return { templateCount: pipeline.stats.templateCount };
  });

  // POST /api/v1/calibrate — HITL calibration endpoint
  fastify.post(
    '/api/v1/calibrate',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            samples: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  log: { type: 'string' },
                  expectedTemplate: { type: 'string' },
                },
                required: ['log', 'expectedTemplate'],
              },
            },
          },
          required: ['samples'],
        },
      },
    },
    async (request) => {
      const { samples } = request.body as {
        samples: Array<{ log: string; expectedTemplate: string }>;
      };
      pipeline.calibrateGranularity(samples);
      return { calibrated: true, samplesProcessed: samples.length };
    },
  );

  // GET /api/v1/stats — return full pipeline statistics
  fastify.get('/api/v1/stats', async () => {
    return pipeline.stats;
  });

  // GET /api/v1/metrics — the counters as a JSON snapshot (see /metrics for a scrape)
  fastify.get('/api/v1/metrics', async () => {
    const stats = pipeline.stats;
    return {
      log_parser_logs_total: stats.totalProcessed,
      log_parser_drain_hits: stats.drainHits,
      log_parser_drain_misses: stats.drainMisses,
      log_parser_cache_hits: stats.cacheHits,
      log_parser_llm_calls: stats.llmCalls,
      log_parser_llm_tokens: stats.llmTokensConsumed,
      log_parser_template_count: stats.templateCount,
      log_parser_cache_hit_rate: stats.cacheHitRate,
      log_parser_tokens_per_thousand_lines: stats.tokensPerThousandLines,
    };
  });

  // GET /metrics — the same counters in the format a Prometheus scrape reads.
  //
  // `/api/v1/metrics` answers JSON, which is convenient for a dashboard and
  // unusable for a scrape: Prometheus reads the text exposition format, so a
  // JSON body arrives as a parse error on the collector. Serving both keeps the
  // existing consumer working without asking anyone to run an exporter.
  fastify.get('/metrics', async (_request, reply) => {
    return reply.type(PROMETHEUS_CONTENT_TYPE).send(renderPrometheusMetrics(pipeline.stats));
  });

  // GET /api/v1/health — health check endpoint
  fastify.get('/api/v1/health', async () => {
    return {
      status: 'ok',
      uptime: Date.now() - startTime,
      version: PACKAGE_VERSION,
    };
  });

  // Register global shutdown handlers (once per process, handles multiple instances)
  registerGlobalShutdown(fastify);

  return {
    fastify,
    async start() {
      await fastify.listen({ port: config.port ?? 3000, host: config.host ?? '0.0.0.0' });
    },
    async stop() {
      unregisterFromShutdown(fastify);
      await fastify.close();
    },
  };
}
