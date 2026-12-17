# @agentix-e/log-parser-cli

> Command-line interface for the log-parser framework -- parse logs from files or stdin with Commander.

[![npm](https://img.shields.io/npm/v/@agentix-e/log-parser-cli?color=blue)](https://www.npmjs.com/package/@agentix-e/log-parser-cli)
[![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/AgentiX-E/log-parser/blob/master/LICENSE)

## Overview

`@agentix-e/log-parser-cli` provides the `log-parser` command-line tool for quick, one-shot log parsing from the terminal. Built on Commander, it wraps `LogParserPipeline` (core) and `NodeStreamAdapter` (node) to stream large files line-by-line and output parsed templates as JSON.

Supports multiple log format adapters: Syslog (RFC 5424/3164), Apache Common/Combined, JSON, and auto-detection.

## Installation

```bash
# Global install
npm install -g @agentix-e/log-parser-cli

# Or run directly with npx
npx @agentix-e/log-parser-cli parse -i /var/log/syslog

# As a project dependency
npm install @agentix-e/log-parser-cli
```

## Quick Start

### Parse a Log File

```bash
log-parser parse -i /var/log/nginx/access.log

# Output (one JSON per line):
# {"logId":"0","template":"GET <PATH> HTTP/<NUM> <NUM> <NUM>","source":"drain-loose"}
# {"logId":"1","template":"GET <PATH> HTTP/<NUM> <NUM> <NUM>","source":"drain-strict"}
```

### Parse with a Specific Adapter

```bash
# Syslog format
log-parser parse -i /var/log/syslog -a syslog

# Apache access log format
log-parser parse -i /var/log/apache2/access.log -a apache

# JSON log format
log-parser parse -i /var/log/app.json -a json

# Auto-detection (default)
log-parser parse -i /var/log/messages -a auto
```

### Pipe from stdin

```bash
# Omit --input (or pass `-i -`) to read lines from standard input
cat /var/log/syslog | log-parser parse --adapter syslog
cat app.log | log-parser stats
log-parser parse -i - < app.log
```

### Show Parsing Statistics

```bash
log-parser stats -i /var/log/nginx/access.log -a apache

# Output (the PipelineStats object, indented; zero-valued counters omitted here):
# {
#   "totalProcessed": 2,
#   "drainHits": 1,
#   "drainMisses": 1,
#   "cacheHits": 0,
#   "looseMatches": 0,
#   "llmCalls": 0,
#   "llmTokensConsumed": 0,
#   "templateCount": 1,
#   "cacheHitRate": 0,
#   ...
# }
```

### Help and Version

```bash
log-parser --help

# Usage: log-parser [options] [command]
#
# Intelligent log parsing engine
#
# Commands:
#   parse [options]  Parse log messages
#   stats [options]  Show parsing statistics
#   help [command]   display help for command

log-parser parse --help

# Options:
#   -i, --input <file>     Input log file path (omit or use - for stdin)
#   -a, --adapter <type>   Log format adapter (syslog, apache, json, auto) (default: "auto")

log-parser stats --help

# Options:
#   -i, --input <file>     Input log file path (omit or use - for stdin)
#   -a, --adapter <type>   Log format adapter (syslog, apache, json, auto) (default: "auto")

log-parser --version
# 1.2.0
```

## Programmatic Usage

You can also use the CLI as a library to embed log-parser commands in your own CLI tools:

```typescript
import { createCLI } from '@agentix-e/log-parser-cli';

const program = createCLI();

// Add custom commands
program
  .command('custom-parse')
  .option('-o, --output <format>', 'Output format (json, csv)', 'json')
  .action(async (opts) => {
    // Your custom logic here
  });

program.parse(process.argv);
```

## Adapter Reference

| Adapter | Flag | Description |
|---------|------|-------------|
| `syslog` | `-a syslog` | Parses RFC 5424/3164 syslog messages. Extracts timestamp, hostname, facility, severity. |
| `apache` | `-a apache` | Parses Apache Common and Combined log format. Handles quoted fields, user agents. |
| `json` | `-a json` | Parses JSON log lines. Extracts the `message` field for template extraction. |
| `auto` | `-a auto` | Auto-detects the format per line. Falls back to raw line content on unrecognized formats. |

## API Reference

### `createCLI()`

Returns a Commander `Command` instance with `parse` and `stats` subcommands registered.

```typescript
import { createCLI } from '@agentix-e/log-parser-cli';

const program = createCLI();
program.parse(process.argv);
```

The returned `Command` is a standard Commander program -- you can add additional subcommands, modify descriptions, or integrate into a larger CLI.

## Related Packages

| Package | Purpose |
|---------|---------|
| `@agentix-e/log-parser-core` | Core parsing engine (required) |
| `@agentix-e/log-parser-node` | Node.js I/O adapters used by the CLI for file streaming |
| `@agentix-e/log-parser-server` | REST API alternative for long-running services |
| `@agentix-e/log-parser-llm` | Add LLM enhancement when using programmatic API |

## License

MIT
