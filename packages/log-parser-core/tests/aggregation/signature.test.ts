import { describe, expect, it } from 'vitest';

import { deriveTemplate } from '../../src/aggregation/signature';

describe('deriveTemplate', () => {
  it('masks timestamps, numbers and addresses', () => {
    expect(deriveTemplate('2024-01-01T00:00:00Z INFO user 42 logged in from 10.0.0.1')).toBe(
      '<*> INFO user <*> logged in from <*>',
    );
  });

  it('masks UUIDs, hex literals and long hex identifiers', () => {
    expect(deriveTemplate('session 123e4567-e89b-12d3-a456-426614174000 closed')).toBe(
      'session <*> closed',
    );
    expect(deriveTemplate('malloc failed at 0xdeadbeef')).toBe('malloc failed at <*>');
    expect(deriveTemplate('checksum 9f86d081884c7d659a2feaa0c55ad015 mismatch')).toBe(
      'checksum <*> mismatch',
    );
  });

  it('masks quoted payloads, which carry the per-event message', () => {
    expect(deriveTemplate('msg="connection refused" code=7')).toBe('msg=<*> code=<*>');
  });

  it('masks bare clock times and slashed dates', () => {
    expect(deriveTemplate('11:22:33 tick')).toBe('<*> tick');
    expect(deriveTemplate('2024/01/02 rotated')).toBe('<*> rotated');
  });

  it('masks IPv4 with a port', () => {
    expect(deriveTemplate('listen 127.0.0.1:8080 ready')).toBe('listen <*> ready');
  });

  it('collapses whitespace', () => {
    expect(deriveTemplate('  a   b  ')).toBe('a b');
  });

  it('returns a placeholder for an empty line', () => {
    expect(deriveTemplate('')).toBe('<empty>');
    expect(deriveTemplate('   \n\t ')).toBe('<empty>');
  });

  it('is idempotent, so a derived template can be derived again safely', () => {
    const once = deriveTemplate('2024-01-01 12:00:00 ERROR job 77 failed after 3 retries');
    expect(deriveTemplate(once)).toBe(once);
  });

  it('keeps distinct events distinct', () => {
    const a = deriveTemplate('ERROR job 1 failed after 3 retries');
    const b = deriveTemplate('ERROR job 2 failed after 9 retries');
    const c = deriveTemplate('INFO job 1 completed');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
