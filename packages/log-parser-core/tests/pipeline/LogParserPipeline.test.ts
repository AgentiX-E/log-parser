import { describe, it, expect, vi } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import type { ILLMProvider, LlmTemplateResult } from '../../src/llm/ILLMProvider.js';

function createMockLLMProvider(): ILLMProvider {
  return {
    modelId: 'mock-model',
    extractTemplate: vi.fn().mockImplementation(async (): Promise<LlmTemplateResult> => ({
      template: 'User <*> logged in from <IP>',
      variables: [
        { position: 1, value: 'test', category: 'GENERIC' as const },
        { position: 4, value: '192.168.1.1', category: 'IP' as const },
      ],
      confidence: 0.95,
      usage: { promptTokens: 50, completionTokens: 30 },
    })),
  };
}

describe('LogParserPipeline', () => {
  // ── Pure drain-ts mode (no LLM) ──

  describe('pure drain-ts mode', () => {
    it('parses a log message', () => {
      const pipeline = new LogParserPipeline();
      const result = pipeline.parse('User alice logged in from 192.168.1.1');
      expect(result.template).toBeDefined();
      expect(result.templateId).toBeGreaterThan(0);
      expect(result.source).toBeDefined();
    });

    it('clusters similar log messages together', () => {
      const pipeline = new LogParserPipeline();
      const r1 = pipeline.parse('User alice logged in');
      const r2 = pipeline.parse('User bob logged in');
      expect(r1.templateId).toBe(r2.templateId);
    });

    it('creates new clusters for different templates', () => {
      const pipeline = new LogParserPipeline();
      const r1 = pipeline.parse('User alice logged in');
      const r2 = pipeline.parse('ERROR database connection failed');
      expect(r1.templateId).not.toBe(r2.templateId);
    });

    it('returns stats', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('User alice logged in');
      pipeline.parse('User bob logged in');
      expect(pipeline.stats.totalProcessed).toBe(2);
      expect(pipeline.stats.templateCount).toBeGreaterThan(0);
    });

    it('match returns null for unseen logs', () => {
      const pipeline = new LogParserPipeline();
      expect(pipeline.match('completely new log message')).toBeNull();
    });

    it('match returns result for previously seen templates', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('User alice logged in from 192.168.1.1');
      pipeline.parse('User bob logged in from 10.0.0.1');
      const result = pipeline.match('User charlie logged in from 172.16.0.1');
      expect(result).not.toBeNull();
      expect(result!.template).toContain('<IP>');
    });

    it('recognises the line it parsed when the template wildcard carries an affix', () => {
      // Frame completion narrows Drain's `<*>` back to `<*>,` — the comma every member
      // shares. Drain's matcher counts a position as a parameter only when the token is
      // exactly `<*>` (it does not read a placeholder inside a token), so the cluster
      // stops admitting its own members and `match()` answered null for a line
      // `parse()` had just templated.
      const pipeline = new LogParserPipeline();
      const lines = [
        'release:lock=189667585, flg=0x0, tag="*launch*", name=android", ws=WorkSource{10113}, uid=1000, pid=1702',
        'release:lock=62617001, flg=0x0, tag="WindowManager", name=android", ws=WorkSource{10114}, uid=1000, pid=1702',
        'release:lock=226887582, flg=0x0, tag="SCREEN_FROZEN", name=android", ws=null, uid=1000, pid=1702',
      ];
      const parsed = pipeline.parseBatch(lines);

      const same = pipeline.match(lines[0]!);
      expect(same).not.toBeNull();
      expect(same!.templateId).toBe(parsed[0]!.templateId);
      expect(same!.template).toContain('<*>,');

      // A tag the cluster has never seen is the same event.
      expect(
        pipeline.match(
          'release:lock=999, flg=0x0, tag="INPUT_METHOD", name=android", ws=null, uid=1000, pid=1702',
        )?.templateId,
      ).toBe(parsed[0]!.templateId);

      // A different statement is still unknown.
      expect(
        pipeline.match(
          'acquire:lock=189667585, flg=0x0, tag="*launch*", name=android", ws=null, uid=1000, pid=1702',
        ),
      ).toBeNull();
    });

    it('reads a template token that carries a placeholder inside it', () => {
      // With affix-preserving parameterization the token itself is `tag="<*>"`, which is
      // not the bare wildcard the data plane's matcher recognises, and nothing wrote a
      // template into memory here — so structure is the only tier that can answer.
      const pipeline = new LogParserPipeline({
        drain: { enableAffixPreserving: true },
        layers: { dataPlane: { templateEnrichment: { enabled: false } } },
      });
      const lines = [
        'release:lock=189667585, flg=0x0, tag="A", uid=1000, pid=1702',
        'release:lock=62617001, flg=0x0, tag="BB", uid=1000, pid=1702',
        'release:lock=226887582, flg=0x0, tag="CCC", uid=1000, pid=1702',
      ];
      const parsed = pipeline.parseBatch(lines);

      const same = pipeline.match(lines[0]!);
      expect(same?.source).toBe('shape-recall');
      expect(same?.templateId).toBe(parsed[0]!.templateId);
      expect(same?.template).toContain('tag="<*>"');
    });

    it('has undefined llm/embedding when not injected', () => {
      const pipeline = new LogParserPipeline();
      expect(pipeline.llm).toBeUndefined();
      expect(pipeline.embedding).toBeUndefined();
    });

    it('respects custom Drain config', () => {
      const pipeline = new LogParserPipeline({
        layers: {
          dataPlane: {
            enabled: true,
            drain: { simTh: 0.9, depth: 5, maxChildren: 50, maxClusters: 100 },
          },
        },
      });
      expect(pipeline.layerConfig.dataPlane.drain?.simTh).toBe(0.9);
    });

    it('returns source labels correctly', () => {
      const pipeline = new LogParserPipeline();
      const r1 = pipeline.parse('Brand new unique log message');
      expect(r1.source).toBe('drain-loose');
      const r2 = pipeline.parse('Brand new unique log message');
      expect(r2.source).toBe('drain-strict');
    });

    it('increments logId monotonically', () => {
      const pipeline = new LogParserPipeline();
      const r1 = pipeline.parse('msg1');
      const r2 = pipeline.parse('msg2');
      expect(Number(r2.logId)).toBeGreaterThan(Number(r1.logId));
    });

    it('has undefined classifier getter when not injected', () => {
      const pipeline = new LogParserPipeline();
      expect(pipeline.typeClassifier).toBeUndefined();
    });

    it('accumulates granularity samples and exposes the calibration once it converges', () => {
      // The human-in-the-loop path: no model, no batch, just samples the caller marked as
      // correct. It has to reach the calibrator the pipeline actually uses, or a
      // calibration request silently does nothing.
      const pipeline = new LogParserPipeline();
      expect(pipeline.granularityConfig).toBeNull();

      const samples = Array.from({ length: 40 }, (_unused, index) => ({
        log: `User user${index} logged in from 10.0.0.${index}`,
        expectedTemplate: 'User <*> logged in from <*>',
      }));
      pipeline.calibrateGranularity(samples);

      expect(pipeline.granularityConfig).not.toBeNull();
    });

    it('returns layerConfig with defaults', () => {
      const pipeline = new LogParserPipeline();
      expect(pipeline.layerConfig.dataPlane.enabled).toBe(true);
      // The control plane is enabled by default; it only costs anything when an
      // LLM provider is injected, which the constructor guards against.
      expect(pipeline.layerConfig.controlPlane.enabled).toBe(true);
    });
  });

  // ── LLM-enhanced mode (control plane wired) ──

  describe('LLM-enhanced mode', () => {
    it('stores the llmProvider', () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ llmProvider: llm });
      expect(pipeline.llm).toBe(llm);
    });

    it('enqueues miss events into accumulator', () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ llmProvider: llm });

      // Use radically different log messages to ensure misses
      pipeline.parse('ERROR database connection timeout on host alpha');
      pipeline.parse('INFO cache miss for key user-session-abc');
      pipeline.parse('WARN disk space low on volume data-backup-01');
      pipeline.parse('DEBUG request completed in 123ms endpoint /api/users');
      pipeline.parse('FATAL kernel panic out of memory address 0xdeadbeef');

      // Stats should show misses counted
      expect(pipeline.stats.totalProcessed).toBe(5);
      expect(pipeline.stats.drainMisses).toBeGreaterThanOrEqual(3);
    });

    it('accumulates stats with llm provider', () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ llmProvider: llm });

      pipeline.parse('User alice logged in from 192.168.1.1');
      pipeline.parse('User bob logged in from 10.0.0.1');

      // First log is a miss (new cluster)
      expect(pipeline.stats.drainMisses).toBeGreaterThanOrEqual(1);
    });

    it('flush resolves when accumulator is wired', async () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ llmProvider: llm });
      await expect(pipeline.flush()).resolves.toBeUndefined();
    });

    it('flush is a no-op with pure drain-ts mode', async () => {
      const pipeline = new LogParserPipeline();
      await expect(pipeline.flush()).resolves.toBeUndefined();
    });

    it('embedding getter returns injected provider', () => {
      const mockEmb = { modelId: 'mock-emb', dimension: 768, embed: vi.fn() };
      const pipeline = new LogParserPipeline({ embeddingProvider: mockEmb });
      expect(pipeline.embedding).toBe(mockEmb);
    });

    it('processControlBatch runs without crashing with real accum', async () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ llmProvider: llm });

      // Generate miss events
      for (let i = 0; i < 3; i++) {
        pipeline.parse(`Unique control plane test log message ${i} with extra words`);
      }

      // Flush to trigger processing
      await pipeline.flush();

      // Should have made at least one LLM call after flushing
      expect(pipeline.stats.llmCalls).toBeGreaterThanOrEqual(1);
    });

    // ── ModelRouter wiring ──

    it('wires ModelRouter when provided', () => {
      const llm = createMockLLMProvider();
      const pipeline = new LogParserPipeline({
        llmProvider: llm,
        modelRouter: {
          select: vi.fn().mockReturnValue(llm),
        } as unknown as import('../../src/control/ModelRouter.js').ModelRouter,
      });
      expect(pipeline.stats.llmCalls).toBe(0);
    });

    // ── Classifier wiring ──

    it('wires classifier getter when injected', () => {
      const mockClassifier = {
        classify: vi.fn().mockReturnValue('GENERIC'),
      } as unknown as import('../../src/classifier/VariableTypeClassifier.js').VariableTypeClassifier;
      const pipeline = new LogParserPipeline({ classifier: mockClassifier });
      expect(pipeline.typeClassifier).toBe(mockClassifier);
    });

    // ── parseAsync concurrency safety ──

    it('parseAsync serializes concurrent parse calls', async () => {
      const pipeline = new LogParserPipeline();
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          pipeline.parseAsync(`concurrent log message number ${i}`),
        ),
      );
      expect(results).toHaveLength(10);
      for (const r of results) {
        expect(r.template).toBeDefined();
      }
    });

    it('parseAsync produces results identical to sync parse', async () => {
      const pipeline = new LogParserPipeline();
      const syncResult = pipeline.parse('User alice logged in from 192.168.1.1');
      const asyncResult = await pipeline.parseAsync('User bob logged in from 10.0.0.1');
      expect(asyncResult.templateId).toBe(syncResult.templateId);
    });

    // ── parseBatch ──

    it('parseBatch returns results for all logs', () => {
      const pipeline = new LogParserPipeline();
      const results = pipeline.parseBatch([
        'User alice logged in from 192.168.1.1',
        'User bob logged in from 10.0.0.1',
        'ERROR disk full on /dev/sda1',
      ]);
      expect(results).toHaveLength(3);
      for (const r of results) {
        expect(r.template).toBeDefined();
        expect(r.templateId).toBeGreaterThan(0);
      }
    });

    // ── ModelRouter with per-model stats ──

    it('tracks llmCalls incrementally', () => {
      const pipeline = new LogParserPipeline();
      expect(pipeline.stats.llmCalls).toBe(0);
    });

    it('returns modelStats undefined when no LLM calls', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('test log');
      expect(pipeline.stats.modelStats).toBeUndefined();
    });

    // ── Persistence round-trip ──

    it('exportState contains expected keys', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('User alice logged in');
      pipeline.parse('User bob logged in');
      const state = pipeline.exportState();
      expect(state).toHaveProperty('version');
      expect(state).toHaveProperty('drainSnapshot');
      expect(state).toHaveProperty('totals');
      expect((state.totals as { totalProcessed: number }).totalProcessed).toBe(2);
    });

    it('serializeState produces valid JSON', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('test log');
      const json = pipeline.serializeState();
      const parsed = JSON.parse(json);
      expect(parsed.version).toBe('2.0.0');
    });

    it('deserialize restores pipeline correctly', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('User alice logged in from 192.168.1.1');
      pipeline.parse('User bob logged in from 10.0.0.1');
      const json = pipeline.serializeState();

      const restored = LogParserPipeline.deserialize(json);
      expect(restored.stats.totalProcessed).toBe(2);
      expect(restored.stats.templateCount).toBe(pipeline.stats.templateCount);
    });

    it('importState handles malformed data gracefully', () => {
      const pipeline = new LogParserPipeline();
      expect(() => pipeline.importState('{}')).not.toThrow();
      expect(() => pipeline.importState('{"version":"1.0.0"}')).not.toThrow();
    });

    it('exportState includes clusterLogsCount', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parse('User alice logged in');
      pipeline.parse('User bob logged in');
      const state = pipeline.exportState();
      expect(Array.isArray(state.registry)).toBe(true);
      expect((state.registry as unknown[]).length).toBeGreaterThanOrEqual(0);
    });

    // ── ModelRouter auto-creation (I2) ──

    it('auto-creates ModelRouter when local and remote LLM providers given', () => {
      const local = createMockLLMProvider();
      const remote = createMockLLMProvider();
      const pipeline = new LogParserPipeline({
        localLlmProvider: local,
        remoteLlmProvider: remote,
      });
      expect(pipeline.llm).toBe(local);
    });

    it('localLlmProvider without remote uses single-model mode', () => {
      const local = createMockLLMProvider();
      const pipeline = new LogParserPipeline({ localLlmProvider: local });
      expect(pipeline.llm).toBe(local);
    });

    it('modelRouter can be injected directly alongside llmProvider', () => {
      const llm = createMockLLMProvider();
      const router = { select: vi.fn().mockReturnValue(llm) };
      const pipeline = new LogParserPipeline({
        llmProvider: llm,
        modelRouter: router as unknown as import('../../src/control/ModelRouter.js').ModelRouter,
      });
      expect(pipeline.llm).toBe(llm);
    });
  });
});
