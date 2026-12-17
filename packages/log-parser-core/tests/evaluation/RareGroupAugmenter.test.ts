/**
 * Template-preserving augmentation for rare groups (TRAIL/TAILOR, arXiv 2609.25261).
 *
 * TAILOR enriches a rare log group with synthetic messages that keep the template
 * fixed and vary only the values, giving template inference more structural evidence.
 * This is the rule-based, zero-token form: no model is called to invent values; a
 * deterministic rule derives same-category alternatives from the observed values.
 * The tests pin the one property that matters — the template is preserved — plus the
 * properties that make the output auditable: deterministic, non-duplicating, and
 * no-op on groups that cannot be safely varied.
 */
import { describe, expect, it } from 'vitest';
import {
  augmentRareGroup,
  deriveValueVariants,
  semanticCategoryOf,
} from '../../src/evaluation/RareGroupAugmenter.js';

describe('semanticCategoryOf', () => {
  it('recognises the value categories a rule can safely vary', () => {
    expect(semanticCategoryOf('1902')).toBe('number');
    expect(semanticCategoryOf('007')).toBe('number');
    expect(semanticCategoryOf('172.16.96.116')).toBe('ip');
    expect(semanticCategoryOf('0x7f961cf08cf0')).toBe('hex');
    expect(semanticCategoryOf('node-42')).toBe('identifier');
  });

  it('does not claim plain words as variable values', () => {
    expect(semanticCategoryOf('command')).toBeNull();
    expect(semanticCategoryOf('clusterAddMember')).toBeNull();
    expect(semanticCategoryOf('failed')).toBeNull();
  });

  it('rejects a long non-identifier in linear time', () => {
    const token = 'A' + '0'.repeat(40_000) + '!';
    const start = performance.now();
    expect(semanticCategoryOf(token)).toBeNull();
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('deriveValueVariants', () => {
  it('derives distinct, same-category numbers', () => {
    const variants = deriveValueVariants('1902', 'number', 3);
    expect(variants).toEqual(['1903', '1904', '1905']);
  });

  it('preserves zero-padded width', () => {
    expect(deriveValueVariants('007', 'number', 2)).toEqual(['008', '009']);
  });

  it('derives valid IPs by advancing the last octet', () => {
    expect(deriveValueVariants('172.16.96.116', 'ip', 2)).toEqual([
      '172.16.96.117',
      '172.16.96.118',
    ]);
  });

  it('derives hex values keeping the prefix and digit width', () => {
    expect(deriveValueVariants('0x0a', 'hex', 2)).toEqual(['0x0b', '0x0c']);
  });

  it('returns an empty list for a category it cannot vary', () => {
    expect(deriveValueVariants('word', 'identifier', 3)).toEqual([]);
  });

  it('returns nothing for a non-positive request', () => {
    expect(deriveValueVariants('1902', 'number', 0)).toEqual([]);
    expect(deriveValueVariants('1902', 'number', -1)).toEqual([]);
  });

  it('refuses tokens that do not actually match the requested category', () => {
    // category is a caller-supplied parameter, so derive validates it independently.
    expect(deriveValueVariants('not-an-ip', 'ip', 2)).toEqual([]);
    expect(deriveValueVariants('not-hex', 'hex', 2)).toEqual([]);
    expect(deriveValueVariants('999.1.1.1', 'ip', 2)).toEqual([]); // octet > 255
  });

  it('stops at the IP address-space boundary instead of wrapping', () => {
    // 255.255.255.254 + 3 overflows; the rule stops rather than emitting a bad IP.
    const variants = deriveValueVariants('255.255.255.254', 'ip', 3);
    expect(variants).toEqual(['255.255.255.255']);
  });

  it('wraps a full-width hex value deterministically', () => {
    expect(deriveValueVariants('0xff', 'hex', 2)).toEqual(['0x00', '0x01']);
  });

  it('refuses values beyond the safe-integer range', () => {
    // A token too long to be a safe integer cannot be advanced reliably.
    expect(deriveValueVariants('99999999999999999999', 'number', 1)).toEqual([]);
    expect(deriveValueVariants('0xffffffffffffffffffff', 'hex', 1)).toEqual([]);
  });
});

describe('augmentRareGroup', () => {
  it('keeps the literal frame and varies only a numeric value', () => {
    const samples = ['clusterAddMember  (command 1902)'];
    const out = augmentRareGroup(samples, { variantsPerSample: 2 });
    expect(out).toContain('clusterAddMember  (command 1902)');
    expect(out).toContain('clusterAddMember  (command 1903)');
    expect(out).toContain('clusterAddMember  (command 1904)');
    for (const line of out) {
      expect(line.startsWith('clusterAddMember  (command ') && line.endsWith(')')).toBe(true);
    }
  });

  it('varies an IP while keeping the surrounding template', () => {
    const samples = ['ciod: socket to 172.16.96.116:33569'];
    const out = augmentRareGroup(samples, { variantsPerSample: 2 });
    expect(out).toContain('ciod: socket to 172.16.96.117:33569');
    expect(out).toContain('ciod: socket to 172.16.96.118:33569');
  });

  it('produces no duplicates', () => {
    const out = augmentRareGroup(['command 1902'], { variantsPerSample: 3 });
    expect(new Set(out).size).toBe(out.length);
  });

  it('is deterministic', () => {
    const a = augmentRareGroup(['command 1902', 'socket 172.16.96.116']);
    const b = augmentRareGroup(['command 1902', 'socket 172.16.96.116']);
    expect(a).toEqual(b);
  });

  it('never rewrites a version digit inside an identifier (template preservation)', () => {
    // hadoop-metrics2 / HttpServer2 are class/file names, not variable values.
    // A naive \d+ rule would invent hadoop-metrics3 and break the template.
    const samples = [
      'loaded properties from hadoop-metrics2.properties',
      'Started HttpServer2@0.0.0.0',
    ];
    const out = augmentRareGroup(samples, { variantsPerSample: 2 });
    for (const line of out) {
      expect(line).not.toContain('metrics3');
      expect(line).not.toContain('metrics4');
      expect(line).not.toContain('HttpServer3');
      expect(line).not.toContain('HttpServer4');
    }
  });

  it('returns the originals unchanged when no value is safely variable', () => {
    const samples = ['connection refused', 'permission denied'];
    expect(augmentRareGroup(samples)).toEqual(samples);
  });

  it('handles an empty group', () => {
    expect(augmentRareGroup([])).toEqual([]);
  });

  it('caps the total by maxSamples to bound cost', () => {
    const out = augmentRareGroup(['command 1902'], {
      variantsPerSample: 5,
      maxSamples: 3,
    });
    expect(out.length).toBeLessThanOrEqual(3);
  });

  it('a cap of zero returns no lines at all', () => {
    expect(augmentRareGroup(['command 1902'], { maxSamples: 0 })).toEqual([]);
  });

  it('deduplicates identical source lines', () => {
    const out = augmentRareGroup(['command 1902', 'command 1902'], {
      variantsPerSample: 1,
    });
    expect(new Set(out).size).toBe(out.length);
    expect(out.filter((l) => l === 'command 1902').length).toBe(1);
  });

  it('stops mid-variant-loop when the cap is reached', () => {
    // Two variable positions but a cap that is hit after the first derived value.
    const out = augmentRareGroup(['id 1902 port 8080'], {
      variantsPerSample: 3,
      maxSamples: 2,
    });
    expect(out.length).toBe(2); // original + one variant; inner loop breaks at cap
  });
});
