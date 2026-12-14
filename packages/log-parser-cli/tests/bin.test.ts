import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The executable is three lines, and all three are the reason it exists: run the
 * program, and turn a rejection into something a shell can act on. Covering it by
 * exclusion instead would leave the one file whose absence breaks every documented
 * command outside the measurement.
 */
const parseAsync = vi.fn();

vi.mock('../src/cli.js', () => ({
  createCLI: () => ({ parseAsync }),
}));

const originalExitCode = process.exitCode;

describe('the log-parser executable', () => {
  afterEach(() => {
    parseAsync.mockReset();
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
  });

  async function runBin(): Promise<void> {
    vi.resetModules();
    await import('../src/bin.js');
    // The catch handler is a microtask behind `parseAsync`; yield so it runs.
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('runs the program against the process arguments', async () => {
    parseAsync.mockResolvedValue(undefined);
    const argv = process.argv;
    await runBin();
    expect(parseAsync).toHaveBeenCalledWith(argv);
    expect(process.exitCode).toBe(originalExitCode);
  });

  it('reports an Error as its message and sets a failing exit code', async () => {
    parseAsync.mockRejectedValue(new Error('unknown command'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runBin();
    expect(error).toHaveBeenCalledWith('unknown command');
    expect(process.exitCode).toBe(1);
  });

  it('reports a non-Error rejection by stringifying it', async () => {
    parseAsync.mockRejectedValue('plain string');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runBin();
    expect(error).toHaveBeenCalledWith('plain string');
    expect(process.exitCode).toBe(1);
  });
});
