import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const readmePath = resolve(here, '../README.md');

describe('CLI README examples', () => {
  it('shows the JSON parse output the CLI actually prints', () => {
    const body = readFileSync(readmePath, 'utf8');
    expect(body).toContain('blob/master/LICENSE');
    expect(body).not.toContain('blob/main/LICENSE');
    expect(body).toContain('"logId":"0"');
    expect(body).toContain('GET <PATH> HTTP/<NUM> <NUM> <NUM>');
    expect(body).not.toContain('"logId":1');
  });

  it('lists the stats fields the pipeline exposes', () => {
    const body = readFileSync(readmePath, 'utf8');
    expect(body).toContain('"drainMisses"');
    expect(body).toContain('"templateCount"');
  });
});
