#!/usr/bin/env node
/**
 * The executable the `log-parser` command resolves to.
 *
 * `createCLI()` builds a program; something has to run it against `process.argv`,
 * and that is the whole job here. It lives in its own module because a library
 * entry point must not parse the host's arguments as a side effect of being
 * imported — which is exactly what happened while `package.json` pointed at a
 * `bin` that only exported a factory: `npx @agentix-e/log-parser-cli parse -i x`
 * had nothing to execute.
 *
 * A rejected command is reported as a message and a non-zero exit code rather
 * than an unhandled rejection: a CLI's last line of output is what a script
 * reads, and a stack trace is not one.
 */
import { createCLI } from './cli.js';

createCLI()
  .parseAsync(process.argv)
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
