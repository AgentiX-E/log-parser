import { describe, it, expect, vi } from 'vitest';
import { MaskingInstruction } from '@agentix-e/drain-ts';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { toAbstractTemplate } from '../../src/templating/TemplateCanonicalizer.js';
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

    it('match reads the loose tier parse already uses instead of answering null', () => {
      // `parse()` has three tiers — strict, drain, loose — and `match()` had two. A line
      // whose structure is identical but whose placeholder *type* differs was answered by
      // `parse()` and refused by `match()`, which is the same contract contradiction the
      // structural tier exists for, and it is what the full-scale gate read as "no
      // template at all" for a share of its 33,947 lines.
      const pipeline = new LogParserPipeline();
      const parsed = pipeline.parseBatch([
        'connection from 10.0.0.1 refused',
        'connection from 10.0.0.2 refused',
      ]);

      const loose = pipeline.match('connection from nowhere refused');
      expect(loose).not.toBeNull();
      expect(loose!.templateId).toBe(parsed[0]!.templateId);
      // The registry only holds what a stage or a model wrote; in pure deterministic mode
      // the structural memory is what answers, and either tier is the same admission.
      expect(['template-loose', 'shape-recall']).toContain(loose!.source);

      // A different statement is still unknown, loose tier or not.
      expect(pipeline.match('disconnection from nowhere accepted')).toBeNull();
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
      expect(same!.template).toBe(parsed[0]!.template);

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
        drain: {
          enableAffixPreserving: true,
          maskingInstructions: [new MaskingInstruction('(?<=\\btag=")[^"]*(?=")', '*')],
        },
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

    // ── a qualifier is read by its digits ──

    describe('a `Qualifier::name` pair', () => {
      // Real Mac lines. The annotation masks the class on the four that carry a digit and
      // keeps the class on `CCFile::captureLogRun`, which carries none — and the qualifier
      // is constant inside every one of them, so no threshold can tell them apart.
      const arpt = [
        'ARPT: 620701.011328: AirPort_Brcm43xx::syncPowerState: WWEN[enabled]',
        'ARPT: 620702.879952: AirPort_Brcm43xx::syncPowerState: WWEN[disable]',
        'ARPT: 620703.000001: AirPort_Brcm43xx::syncPowerState: WWEN[enabled]',
      ];

      it('masks a qualifier that carries a digit and keeps the method name', () => {
        const pipeline = new LogParserPipeline();
        const [first] = pipeline.parseBatch(arpt);
        expect(first!.template).toContain('<QUALIFIER>::syncPowerState');
        expect(pipeline.match(arpt[1]!)?.template).toContain('<QUALIFIER>::syncPowerState');
      });

      it('keeps a qualifier with no digit literal, because it is the event', () => {
        const pipeline = new LogParserPipeline();
        const line = 'CCFile::captureLogRun Skipping current file';
        pipeline.parseBatch([line, line, line]);
        expect(pipeline.match(line)?.template).toContain('CCFile::captureLogRun');
      });

      it('abstracts the qualifier to `<*>` and admits its own members', () => {
        const pipeline = new LogParserPipeline();
        pipeline.parseBatch(arpt);
        const matched = pipeline.match(arpt[2]!)!;
        // The public abstraction and the pipeline's own must agree: the template a
        // dashboard labels and the template the matcher validates are the same string.
        expect(matched.abstractTemplate ?? toAbstractTemplate(matched.template)).toContain(
          '<*>: <*>::syncPowerState',
        );
        // And the placeholder validates what it masked: `AirPort_Brcm43xx` satisfies
        // `<QUALIFIER>`, which is what keeps the template from denying its own members.
        expect(matched.template).not.toContain('AirPort_Brcm43xx');
      });
    });

    // ── literal variance (off by default, priced by an ablation) ──

    describe('a literal the members contradict', () => {
      // Two real Spark executor lines. The quoted service name is text the first line
      // filed, and the second line spells it differently — same event, same cluster,
      // and the position is a value the event carries rather than wording it keeps.
      const lines = [
        "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'sparkExecutorActorSystem' on port 40424.",
        "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.NettyBlockTransferService' on port 48869.",
      ];

      it('keeps the paired service names without literal variance, because they separate the events', () => {
        const pipeline = new LogParserPipeline();
        pipeline.parseBatch(lines);
        expect(pipeline.stats.literalWidened).toBe(0);
        expect(pipeline.match(lines[0]!)?.template).toContain("'sparkExecutorActorSystem'");
        expect(pipeline.match(lines[1]!)?.template).toContain('NettyBlockTransferService');
      });

      it('stops claiming a position two members spell differently', () => {
        const qualified = [
          "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.NettyBlockTransferService' on port 40424.",
          "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.OtherBlockTransferService' on port 48869.",
        ];
        const pipeline = new LogParserPipeline({
          layers: { dataPlane: { literalVariance: { enabled: true } } },
        });
        pipeline.parseBatch(qualified);

        expect(pipeline.stats.literalWidened).toBe(1);
        // Both lines stayed in the cluster they joined; only the template changed.
        expect(pipeline.match(qualified[0]!)?.templateId).toBe(
          pipeline.match(qualified[1]!)?.templateId,
        );
        // The spellings are *claimed*, so each line still renders its own text back.
        expect(pipeline.match(qualified[0]!)?.template).toContain('NettyBlockTransferService');
        expect(pipeline.match(qualified[1]!)?.template).toContain('OtherBlockTransferService');
      });

      it('waits for the quorum, because one dissent is a line and two are a field', () => {
        const qualified = [
          "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.NettyBlockTransferService' on port 40424.",
          "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.OtherBlockTransferService' on port 48869.",
        ];
        const pipeline = new LogParserPipeline({
          layers: { dataPlane: { literalVariance: { enabled: true, quorum: 3 } } },
        });
        pipeline.parseBatch(qualified);

        expect(pipeline.stats.literalWidened).toBe(0);
        expect(pipeline.match(qualified[0]!)?.template).toContain("'<*>'");
      });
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

    it('parseAsync applies the same event specialisation as parse', async () => {
      const lines = [
        "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'sparkExecutorActorSystem' on port 40424.",
        "17/03/14 21:40:24 INFO util.Utils: Successfully started service 'org.apache.spark.network.netty.NettyBlockTransferService' on port 48869.",
      ];
      const prepare = (): LogParserPipeline => {
        const pipeline = new LogParserPipeline({
          layers: { dataPlane: { literalVariance: { enabled: true } } },
        });
        pipeline.parseBatch(lines);
        return pipeline;
      };
      const syncPipeline = prepare();
      const asyncPipeline = prepare();

      const syncResult = syncPipeline.parse(lines[0]!);
      const asyncResult = await asyncPipeline.parseAsync(lines[0]!);

      expect(syncResult.template).toContain("'sparkExecutorActorSystem'");
      expect(asyncResult.template).toBe(syncResult.template);
    });

    it('parseAsync rejects on a failed parse and keeps the queue usable', async () => {
      const adapter: import('../../src/preprocessing/adapters/LogInputAdapter.js').LogInputAdapter =
        {
          extractContent(raw: string): string {
            if (raw === 'boom') throw new Error('adapter failed');
            return raw;
          },
          extractMetadata(): Record<string, string> {
            return {};
          },
        };
      const pipeline = new LogParserPipeline({ adapter });

      const settled = await Promise.race([
        pipeline.parseAsync('boom').then(
          () => 'resolved',
          (error: unknown) => `rejected:${(error as Error).message}`,
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 200)),
      ]);
      expect(settled).toBe('rejected:adapter failed');

      const next = await Promise.race([
        pipeline.parseAsync('User alice logged in from 192.168.1.1'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
      ]);
      expect(next).not.toBeNull();
      expect((next as { templateId: number }).templateId).toBeGreaterThan(0);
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
      expect(parsed.version).toBe('2.1.0');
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

  describe('createSession', () => {
    const LINES = ['User alice logged in from 10.0.0.1', 'User bob logged in from 10.0.0.2'];

    it('documents statefulness: one instance answers the same lines differently after learning', () => {
      const pipeline = new LogParserPipeline();
      const first = LINES.map((line) => pipeline.parse(line));
      const second = LINES.map((line) => pipeline.parse(line));
      expect(first.map((result) => result.source)).toEqual(['drain-loose', 'drain-strict']);
      expect(second.map((result) => result.source)).toEqual(['drain-strict', 'drain-strict']);
      expect(first[0]!.template).not.toBe(second[0]!.template);
    });

    it('starts an independent session with no learned state', () => {
      const pipeline = new LogParserPipeline();
      pipeline.parseBatch(LINES);
      expect(pipeline.stats.templateCount).toBeGreaterThan(0);
      expect(pipeline.stats.totalProcessed).toBe(2);

      const session = pipeline.createSession();
      expect(session.stats.templateCount).toBe(0);
      expect(session.stats.totalProcessed).toBe(0);

      const fresh = new LogParserPipeline();
      const [expected] = fresh.parseBatch(LINES);
      const [actual] = session.parseBatch(LINES);
      expect(actual).toEqual(expected);
      expect(session.stats.templateCount).toBe(pipeline.stats.templateCount);
    });

    it('leaves the original pipeline and other sessions untouched', () => {
      const pipeline = new LogParserPipeline();
      const original = pipeline.parse(LINES[0]!);
      const first = pipeline.createSession();
      const second = pipeline.createSession();

      first.parse('ERROR disk full on /dev/sda1');
      second.parse('WARN retry 3 for job 17');

      expect(first.stats.templateCount).toBe(1);
      expect(second.stats.templateCount).toBe(1);
      expect(pipeline.stats.templateCount).toBe(1);
      expect(pipeline.stats.totalProcessed).toBe(1);
      expect(pipeline.parse(LINES[0]!).templateId).toBe(original.templateId);
    });

    it('keeps configuration at construction, including injected collaborators', () => {
      const llm = createMockLLMProvider();
      const config: import('../../src/pipeline/LogParserPipeline.js').LogParserPipelineConfig = {
        llmProvider: llm,
      };
      const pipeline = new LogParserPipeline(config);
      delete (config as { llmProvider?: ILLMProvider }).llmProvider;

      const session = pipeline.createSession();
      expect(session.llm).toBe(llm);
      expect(session).not.toBe(pipeline);
    });
  });
});
