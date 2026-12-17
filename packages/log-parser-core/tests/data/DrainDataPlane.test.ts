import { describe, it, expect } from 'vitest';
import { MaskingInstruction } from '@agentix-e/drain-ts';
import { DrainDataPlane } from '../../src/data/DrainDataPlane.js';
import { ENHANCED_MASKING_INSTRUCTIONS } from '../../src/masking/EnhancedMasking.js';

describe('DrainDataPlane', () => {
  const drain = new DrainDataPlane();

  it('trains and returns match for similar logs', () => {
    const r1 = drain.train('User alice logged in');
    expect(r1.kind).toBe('miss');
    expect(r1.template).toBeDefined();

    const r2 = drain.train('User bob logged in');
    expect(r2.kind).toBe('match');
    expect(r2.templateId).toBe(r1.templateId);
  });

  it('creates new template for different logs', () => {
    const r1 = drain.train('Unique pattern alpha');
    const r2 = drain.train('Totally different pattern beta');
    expect(r1.templateId).not.toBe(r2.templateId);
  });

  it('match finds existing template', () => {
    drain.train('System startup sequence initiated');
    drain.train('System startup sequence completed');
    const match = drain.match('System startup sequence triggered');
    expect(match).not.toBeNull();
    expect(match!.template).toBeDefined();
  });

  it('match returns null for unseen pattern', () => {
    expect(drain.match('completely new unseen message')).toBeNull();
  });

  it('reports templateCount correctly', () => {
    const d = new DrainDataPlane();
    d.train('Template one');
    d.train('Template two different');
    expect(d.templateCount).toBe(2);
  });

  it('reports totalProcessed correctly', () => {
    const d = new DrainDataPlane();
    d.train('Log one');
    d.train('Log two');
    d.train('Log three');
    expect(d.totalProcessed).toBe(3);
  });

  it('train with masking: IPs are parameterized', () => {
    const d = new DrainDataPlane();
    const r1 = d.train('Connection from 192.168.1.1');
    const r2 = d.train('Connection from 10.0.0.1');
    expect(r1.templateId).toBe(r2.templateId);
  });
});

describe('DrainDataPlane v1.1.0 features', () => {
  it('creates Drain engine by default', () => {
    const plane = new DrainDataPlane();
    expect(plane.engineType).toBe('Drain');
  });

  it('creates JaccardDrain engine when configured', () => {
    const plane = new DrainDataPlane({ engine: 'JaccardDrain' });
    expect(plane.engineType).toBe('JaccardDrain');
  });

  it('JaccardDrain handles variable-length logs', () => {
    const plane = new DrainDataPlane({ engine: 'JaccardDrain' });
    const r1 = plane.train('User alice logged in');
    expect(r1.kind).toBe('miss');
    // JaccardDrain uses first-token-based tree with Jaccard similarity,
    // supporting different token counts between messages
    const r2 = plane.train('User bob logged in successfully');
    expect(r2.template).toBeDefined();
  });

  it('enables extended masking', () => {
    const plane = new DrainDataPlane({ extendedMasking: true });
    const r1 = plane.train('Connection from 192.168.1.1:8080 /var/log/syslog');
    expect(r1.template).toBeDefined();
    // Extended masking should detect HOST_PORT and PATH in addition to IP
    expect(plane.templateCount).toBeGreaterThan(0);
  });

  it('enables AEL similarity', () => {
    const plane = new DrainDataPlane({ enableAELSimilarity: true });
    const r1 = plane.train('User alice logged in from 192.168.1.1');
    expect(r1.kind).toBe('miss');
    const r2 = plane.train('User bob logged in from 10.0.0.1');
    expect(r2.kind).toBe('match');
  });

  it('enables adjacent fusion', () => {
    const plane = new DrainDataPlane({ enableAdjacentFusion: true });
    const r1 = plane.train('Process started with pid 1234');
    expect(r1.template).toBeDefined();
  });

  it('enables param binning', () => {
    const plane = new DrainDataPlane({ enableParamBinning: true });
    const r1 = plane.train('User alice logged in from 192.168.1.1');
    expect(r1.template).toBeDefined();
  });

  it('enables affix preserving', () => {
    const plane = new DrainDataPlane({ enableAffixPreserving: true });
    const r1 = plane.train('bytes4096sent');
    expect(r1.template).toBeDefined();
  });

  it('enables cluster merge', () => {
    const plane = new DrainDataPlane({ enableClusterMerge: true });
    plane.train('User alice logged in');
    plane.train('User bob logged in');
    const merged = plane.mergeClusters();
    expect(merged).toBeGreaterThanOrEqual(0);
  });

  it('learnTokens does not throw', () => {
    const plane = new DrainDataPlane({ enableAdjacentFusion: true });
    expect(() => plane.learnTokens(['User alice logged in', 'User bob logged in'])).not.toThrow();
  });

  it('uses preprocessor when provided', () => {
    const plane = new DrainDataPlane({
      preprocessor: (msg) => msg.replace(/,\s+/g, ' '),
    });
    const r1 = plane.train('User, alice, logged, in');
    expect(r1.template).toBeDefined();
  });

  it('save and load preserves engine type', () => {
    const plane = new DrainDataPlane({ engine: 'JaccardDrain' });
    plane.train('User alice logged in');
    const snapshot = plane.saveSnapshot();
    const restored = DrainDataPlane.fromSnapshot(snapshot, { engine: 'JaccardDrain' });
    expect(restored.engineType).toBe('JaccardDrain');
    expect(restored.templateCount).toBe(1);
  });
});

describe('DrainDataPlane — configuration and snapshot edges', () => {
  it('keeps addresses unmasked when masking is disabled', () => {
    const masked = new DrainDataPlane();
    const unmasked = new DrainDataPlane({ disableMasking: true });

    masked.train('connection from 10.1.2.3 accepted');
    unmasked.train('connection from 10.1.2.3 accepted');

    expect(masked.match('connection from 10.1.2.3 accepted')?.template).toContain('<IP>');
    expect(unmasked.match('connection from 10.1.2.3 accepted')?.template).toContain('10.1.2.3');
  });

  it('refuses to retemplate a cluster that does not exist or changes arity', () => {
    const plane = new DrainDataPlane();
    const result = plane.train('alpha beta gamma');

    expect(plane.retemplate(9999, ['alpha', 'beta', 'gamma'])).toBe(false);
    expect(plane.retemplate(result.templateId, ['alpha', 'beta'])).toBe(false);
    expect(plane.retemplate(result.templateId, ['alpha', 'beta', '<*>'])).toBe(true);
  });

  it('ignores a snapshot without a clusters array', () => {
    const plane = new DrainDataPlane();
    plane.train('alpha beta gamma');

    plane.loadSnapshot(new TextEncoder().encode('{"unexpected":true}'));

    expect(plane.templateCount).toBe(1);
  });

  it('restores the highest cluster id, not the last one seen', () => {
    const source = new DrainDataPlane();
    // Distinct leading tokens keep these in distinct clusters.
    for (const line of [
      'alpha one opened',
      'beta two opened',
      'gamma three opened',
      'delta four opened',
      'epsilon five opened',
    ]) {
      source.train(line);
    }

    const snapshot = source.saveSnapshot();
    const parsed = JSON.parse(new TextDecoder().decode(snapshot)) as { clusters: unknown[] };
    parsed.clusters.reverse();

    const target = new DrainDataPlane();
    target.loadSnapshot(new TextEncoder().encode(JSON.stringify(parsed)));

    // A later registration must not reuse an existing id.
    const id = target.registerTemplate(['brand', 'new', 'shape']);
    expect(id).toBeGreaterThanOrEqual(5);
  });
});

describe('DrainDataPlane — custom masking chain', () => {
  it('installs the supplied chain instead of the preset', () => {
    const plane = new DrainDataPlane({
      extendedMasking: true,
      maskingInstructions: [
        new MaskingInstruction(String.raw`(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})`, 'ADDR'),
      ],
    });

    expect(plane.match('connection from 10.1.2.3 accepted')).toBeNull();
    plane.train('connection from 10.1.2.3 accepted');
    const template = plane.match('connection from 10.1.2.3 accepted')!.template;

    // The custom rule names itself; the preset names would say `<IP>`.
    expect(template).toContain('<ADDR>');
    expect(template).not.toContain('<IP>');
  });

  it('treats an empty chain as "no masking", without also needing disableMasking', () => {
    const plane = new DrainDataPlane({ extendedMasking: true, maskingInstructions: [] });
    plane.train('connection from 10.1.2.3 accepted');

    expect(plane.match('connection from 10.1.2.3 accepted')!.template).toContain('10.1.2.3');
  });

  it('lets the caller remove one rule from the enhanced preset', () => {
    // The shape the masking ablation relies on: every rule but NUM.
    const withoutNum = ENHANCED_MASKING_INSTRUCTIONS.filter(
      (instruction) => instruction.maskName !== 'NUM',
    );
    const plane = new DrainDataPlane({ maskingInstructions: withoutNum });
    plane.train('connection from 10.1.2.3 took 250 ms');

    const template = plane.match('connection from 10.1.2.3 took 250 ms')!.template;
    expect(template).toContain('<IP>');
    expect(template).toContain('250');
  });
});

describe('DrainDataPlane — evidence primitives', () => {
  const LINES = [
    'session opened uid=1000 rhost=10.1.2.3 done',
    'session opened uid=1001 rhost=intranet.example.com done',
  ];

  it('exposes the masked tokens a cluster was actually built from', () => {
    // `tokenize()` stops before masking. A caller reasoning about *observed values*
    // at a template position needs the text the cluster saw, and that text is masked.
    const plane = new DrainDataPlane();
    expect(plane.tokenize(LINES[0]!)).toContain('rhost=10.1.2.3');
    expect(plane.maskedTokens(LINES[0]!)).toContain('rhost=<IP>');
  });

  it('reports a cluster template, its size, and every shape', () => {
    const plane = new DrainDataPlane();
    const first = plane.train(LINES[0]!);
    plane.train(LINES[1]!);

    expect(plane.templateOf(first.templateId)).toEqual(plane.match(LINES[0]!)!.template.split(' '));
    expect(plane.clusterSize(first.templateId)).toBe(2);
    expect(plane.shapes()).toContainEqual({
      clusterId: first.templateId,
      tokens: plane.templateOf(first.templateId),
    });
  });

  it('reports nothing for a cluster that does not exist', () => {
    const plane = new DrainDataPlane();
    expect(plane.templateOf(404)).toBeNull();
    expect(plane.clusterSize(404)).toBe(0);
  });

  it('bins parameters by default', () => {
    // Measured +0.7pp macro FTA over 16 corpora; a default that disagrees with the
    // published number is a discrepancy waiting to be discovered by a user.
    const plane = new DrainDataPlane();
    expect(
      (plane.miner.config as unknown as { enableParamBinning: boolean }).enableParamBinning,
    ).toBe(true);
    expect(new DrainDataPlane({ enableParamBinning: false }).miner.config).toBeDefined();
  });
});

describe('DrainDataPlane closer absorption', () => {
  it('gives the pipeline the same tokens the tree clusters on', () => {
    // `maskedTokens` used to bypass the normalizer pipeline, so a normalizer that
    // rewrote tokens would leave the pipeline and the tree disagreeing about the
    // same line. Both now go through the same rule.
    const plane = new DrainDataPlane({ extendedMasking: true });
    expect(plane.maskedTokens('maxContainerCapability: <memory:8192, vCores:32>')).toEqual([
      'maxContainerCapability:',
      '<memory:<NUM>,',
      'vCores:<NUM>',
    ]);
  });

  it('leaves a balanced token untouched', () => {
    const plane = new DrainDataPlane({ extendedMasking: true });
    expect(plane.maskedTokens('disk (9056) reported')).toEqual(['disk', '(<NUM>)', 'reported']);
  });

  it('reports the absorbed closer through the cluster template', () => {
    const plane = new DrainDataPlane({ extendedMasking: true });
    const result = plane.train('maxContainerCapability: <memory:8192, vCores:32>');
    expect(result.template).not.toContain('>>');
    expect(plane.templateOf(result.templateId)?.join(' ')).not.toContain('>>');
  });
});

describe('DrainDataPlane convention switches', () => {
  it('leaves the closer in place when absorption is switched off', () => {
    const plane = new DrainDataPlane({ extendedMasking: true, absorbClosingBracket: false });
    expect(plane.maskedTokens('maxContainerCapability: <memory:8192, vCores:32>')).toEqual([
      'maxContainerCapability:',
      '<memory:<NUM>,',
      'vCores:<NUM>>',
    ]);
    expect(plane.train('maxContainerCapability: <memory:8192, vCores:32>').template).toContain(
      '>>',
    );
  });
});

describe('DrainDataPlane — oversized lines', () => {
  it('trains a single token longer than the regex source limit without throwing', () => {
    // drain-ts compiles one regex per template. A 50,000-character token made
    // `extractParameters` throw `SyntaxError: Regular expression too large`, so
    // parsing a real line with a large payload crashed the pipeline.
    const plane = new DrainDataPlane();
    const line = 'x'.repeat(50_000);
    const result = plane.train(line);
    expect(result.template).toBe(line);
    expect(result.parameters).toEqual([]);
  });

  it('trains a line with thousands of columns and extracts the changed value', () => {
    // Five thousand tokens overflowed V8's capture stack in the extraction regex
    // (`Stack overflow`). The template is still built by the token-based miner; the
    // fallback parameter walk reads the changed position from the template itself.
    const plane = new DrainDataPlane();
    const base = Array.from({ length: 5000 }, () => 'tok');
    const first = plane.train(base.join(' '));
    expect(first.templateId).toBeGreaterThan(0);

    const changed = base.map((token, index) => (index === 10 ? 'other' : token)).join(' ');
    const second = plane.train(changed);
    expect(second.templateId).toBe(first.templateId);
    expect(second.parameters).toEqual([{ value: 'other', maskName: '*' }]);
  });

  it('keeps inference working after an oversized line was trained', () => {
    const plane = new DrainDataPlane();
    const line = 'y'.repeat(40_000);
    const trained = plane.train(line);
    expect(plane.match(line)).toEqual({
      templateId: trained.templateId,
      template: line,
    });
  });

  it('round-trips the prefix tree so a line matches after restore', () => {
    const lines = [
      'connection from 10.0.0.1 (host-a.example.com) at Mon Jan 01 00:00:00 2024',
      'connection from 10.0.0.2 (host-b.example.com) at Mon Jan 02 00:00:01 2024',
    ];
    const next = 'connection from 10.0.0.3 (host-c.example.com) at Mon Jan 03 00:00:02 2024';
    const source = new DrainDataPlane();
    for (const line of lines) source.train(line);
    const before = source.match(next);
    expect(before).not.toBeNull();

    const restored = DrainDataPlane.fromSnapshot(source.saveSnapshot());
    expect(restored.match(next)?.templateId).toBe(before?.templateId);
    expect(restored.match(next)?.template).toBe(before?.template);
  });

  it('falls back to rebuilding the tree from a legacy snapshot without a tree', () => {
    const source = new DrainDataPlane();
    source.train('alpha one opened');
    source.train('beta two opened');
    const parsed = JSON.parse(new TextDecoder().decode(source.saveSnapshot())) as Record<
      string,
      unknown
    >;
    delete parsed.tree;

    const restored = new DrainDataPlane();
    restored.loadSnapshot(new TextEncoder().encode(JSON.stringify(parsed)));

    expect(restored.templateCount).toBe(2);
    expect(restored.match('alpha one opened')?.templateId).toBeDefined();
  });

  it('ignores a malformed tree and rebuilds from the clusters', () => {
    const source = new DrainDataPlane();
    source.train('alpha one opened');
    const parsed = JSON.parse(new TextDecoder().decode(source.saveSnapshot())) as {
      clusters: unknown[];
      tree?: unknown;
    };
    parsed.tree = { clusterIds: 'bad', children: [] };

    const restored = new DrainDataPlane();
    restored.loadSnapshot(new TextEncoder().encode(JSON.stringify(parsed)));
    expect(restored.templateCount).toBe(1);

    for (const tree of [
      { clusterIds: [1], children: [['token']] },
      { clusterIds: [1], children: 'bad' },
      { clusterIds: [1], children: [[1, { clusterIds: [], children: [] }]] },
      { clusterIds: [1], children: [['ok', null]] },
      { clusterIds: [1], children: [['ok', { clusterIds: ['x'], children: [] }]] },
      { clusterIds: [1], children: [['ok', { clusterIds: [], children: [] }]] },
      [],
      null,
    ]) {
      parsed.tree = tree as unknown;
      const candidate = new DrainDataPlane();
      candidate.loadSnapshot(new TextEncoder().encode(JSON.stringify(parsed)));
      expect(candidate.templateCount).toBe(1);
    }
  });

  it('replaces the previous tree when loading into a used plane', () => {
    const source = new DrainDataPlane();
    source.train('alpha one opened');
    const snapshot = source.saveSnapshot();

    const target = new DrainDataPlane();
    target.train('beta two opened');
    expect(target.match('beta two opened')).not.toBeNull();
    target.loadSnapshot(snapshot);

    expect(target.templateCount).toBe(1);
    expect(target.match('beta two opened')).toBeNull();
    expect(target.match('alpha one opened')?.templateId).toBeDefined();
  });
});
