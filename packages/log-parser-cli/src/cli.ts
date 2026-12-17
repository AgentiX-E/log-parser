import { Command } from 'commander';
import { createRequire } from 'node:module';
import {
  LogParserPipeline,
  SyslogAdapter,
  ApacheAdapter,
  JsonLogAdapter,
  AutoDetectAdapter,
  type LogInputAdapter,
} from '@agentix-e/log-parser-core';
import { NodeStreamAdapter } from '@agentix-e/log-parser-node';

/**
 * The package version, read from the manifest that ships with the build.
 *
 * Hard-coding it made `log-parser --version` report `0.1.0` while the package
 * was published as `1.1.0` — the one number a user checks first to see which
 * build they have. Reading the manifest keeps the two in step without a release
 * script remembering to edit a string.
 */
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

/** Resolve an adapter name to an adapter instance. */
function resolveAdapter(type: string): LogInputAdapter {
  switch (type.toLowerCase()) {
    case 'syslog':
      return new SyslogAdapter();
    case 'apache':
      return new ApacheAdapter();
    case 'json':
      return new JsonLogAdapter();
    case 'auto':
      return new AutoDetectAdapter();
    default:
      throw new Error(`Unknown adapter "${type}". Expected one of: auto, syslog, apache, json.`);
  }
}

/** One pipeline per command, configured with the same adapter the line is read through. */
function buildPipeline(adapterType: string): LogParserPipeline {
  return new LogParserPipeline({ adapter: resolveAdapter(adapterType) });
}

/**
 * Lines from a file, or from standard input when the path is omitted or `-`.
 *
 * The package description and the guide promise pipe workflows; without this
 * branch `cat app.log | log-parser parse` had nothing to read. Piping is the
 * normal way a shell passes a file to a one-shot command, so the default is
 * stdin rather than a required `-i`.
 */
async function* inputLines(path: string | undefined): AsyncIterable<string> {
  if (path === undefined || path === '-') {
    yield* NodeStreamAdapter.fromStdin();
    return;
  }
  yield* NodeStreamAdapter.fromFile(path);
}

/**
 * Create the Commander CLI program for log parsing.
 */
export function createCLI(): Command {
  const program = new Command();

  program.name('log-parser').description('Intelligent log parsing engine').version(version);

  program
    .command('parse')
    .description('Parse log messages')
    .option('-i, --input <file>', 'Input log file path (omit or use - for stdin)')
    .option('-a, --adapter <type>', 'Log format adapter (syslog, apache, json, auto)', 'auto')
    .action(async (opts: { input?: string; adapter: string }) => {
      const pipeline = buildPipeline(opts.adapter);
      for await (const line of inputLines(opts.input)) {
        // The pipeline owns the configured adapter and extracts the payload once;
        // extracting it here as well ran the adapter twice on every line.
        const result = pipeline.parse(line);
        console.log(
          JSON.stringify({
            logId: result.logId,
            template: result.template,
            source: result.source,
          }),
        );
      }
    });

  program
    .command('stats')
    .description('Show parsing statistics')
    .option('-i, --input <file>', 'Input log file path (omit or use - for stdin)')
    .option('-a, --adapter <type>', 'Log format adapter (syslog, apache, json, auto)', 'auto')
    .action(async (opts: { input?: string; adapter: string }) => {
      const pipeline = buildPipeline(opts.adapter);
      for await (const line of inputLines(opts.input)) {
        pipeline.parse(line);
      }
      console.log(JSON.stringify(pipeline.stats, null, 2));
    });

  return program;
}

/** Exported for tests that pin the reported version to the shipped manifest. */
export const CLI_VERSION = version;
