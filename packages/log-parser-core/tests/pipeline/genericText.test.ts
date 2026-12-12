/**
 * Generality: the engine as a template miner for arbitrary line-level text.
 *
 * Every accuracy number in this project comes from Loghub, and a parser that only
 * works on log corpora is a parser whose assumptions were never tested. These
 * tests exercise the properties a *generic* repeated-line miner needs, each one
 * pinned to a defect that the audit found:
 *
 * - **the engine's own template must pass the engine's own write gate** — 208 of
 *   1,156 clusters did not, because the gate's compiler did not know the names the
 *   masking chain emits (`<BLOCK_ID>`, `<HEX>`) or that a placeholder can sit
 *   inside a token (`id[<HEX>]`);
 * - **markup is text, not placeholders** — `<init>` is a stack frame; treating it
 *   as a wildcard merges two events;
 * - **a custom masking chain is first class** — declaring `<ORDER_ID>` must be
 *   enough, with no edit to the compiler;
 * - **preprocessing and tokenisation are honoured** — a `preprocessor`, an
 *   `adapter` or a `tokenizer` that changes nothing is worse than no option.
 */
import { describe, it, expect } from 'vitest';
import { AbstractMaskingInstruction, MaskingInstruction } from '@agentix-e/drain-ts';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import { selectAdoptionTargets } from '../../src/control/ClusterAdoption.js';
import { DrainDataPlane } from '../../src/data/DrainDataPlane.js';
import { JsonLogAdapter } from '../../src/preprocessing/adapters/JsonLogAdapter.js';
import { MultiLangTokenizer } from '../../src/preprocessing/MultiLangTokenizer.js';
import { VariableTypeClassifier } from '../../src/classifier/VariableTypeClassifier.js';
import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '../../src/llm/ILLMProvider.js';

/** An LLM that answers every group with the same template. */
class FixedProvider implements ILLMProvider, IBatchLLMProvider {
  readonly modelId = 'test/fixed';
  readonly supportsBatching = true as const;
  calls = 0;

  constructor(private readonly answer: string) {}

  async extractTemplate(): Promise<LlmTemplateResult> {
    this.calls++;
    return { template: this.answer, variables: [], confidence: 0.9 };
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    this.calls++;
    return {
      templates: groups.map(() => ({
        template: this.answer,
        variables: [],
        confidence: 0.9,
      })),
      usage: { promptTokens: 100, completionTokens: 20 },
    };
  }
}

/**
 * Group parsed lines by the template id the pipeline reported.
 *
 * The template is taken from the parse result rather than from the registry: the
 * registry only holds templates the control plane wrote, while a deterministic run
 * keeps its templates in the data plane.
 */
interface ClusterView {
  readonly template: string;
  readonly lines: string[];
}

function clustersOf(
  pipeline: LogParserPipeline,
  lines: readonly string[],
): Map<number, ClusterView> {
  const clusters = new Map<number, ClusterView>();
  for (const line of lines) {
    const result = pipeline.parse(line);
    const entry = clusters.get(result.templateId);
    if (entry === undefined) {
      clusters.set(result.templateId, { template: result.template, lines: [line] });
      continue;
    }
    if (entry.lines.length < 8) entry.lines.push(line);
  }
  return clusters;
}

describe('generic text: the engine accepts its own templates', () => {
  it('licenses every cluster the engine built, on text with no log grammar', () => {
    // Values vary, literals do not: that is the shape a template is supposed to
    // describe, in an application log rather than a server log.
    const lines = [
      'order 1001 shipped on 2024-01-01',
      'order 1002 shipped on 2024-01-02',
      'order 1003 shipped on 2024-01-03',
      'invoice INV-77 issued for order 1001',
      'invoice INV-78 issued for order 1002',
      'payment 500 received for invoice INV-77',
      'payment 700 received for invoice INV-78',
    ];
    const pipeline = new LogParserPipeline();
    const clusters = clustersOf(pipeline, lines);

    for (const [clusterId, cluster] of clusters) {
      expect(cluster.lines.length).toBeGreaterThan(0);
      expect(
        selectAdoptionTargets(
          cluster.template,
          [{ clusterId, members: cluster.lines }],
          pipeline.placeholderLexicon,
        ),
        `cluster ${clusterId} refuses its own template: ${cluster.template}`,
      ).toContain(clusterId);
    }
  });

  it('refuses a template that does not cover its members, and says so', () => {
    // Drain keeps the first literal it saw, so two lines that differ in a *word*
    // share a cluster whose template names only one of them. The gate is right to
    // refuse: installing that template into such a cluster would force lines under
    // a description that does not hold. This is the boundary of the invariant, not
    // an exception to it.
    const pipeline = new LogParserPipeline();
    const clusters = clustersOf(pipeline, [
      'order 1001 shipped to Shanghai on 2024-01-01',
      'order 1002 shipped to Beijing on 2024-01-02',
    ]);
    const [clusterId, cluster] = [...clusters.entries()][0]!;

    expect(cluster.lines.length).toBe(2);
    expect(cluster.template).toContain('Shanghai');
    expect(
      selectAdoptionTargets(
        cluster.template,
        [{ clusterId, members: cluster.lines }],
        pipeline.placeholderLexicon,
      ),
    ).toEqual([]);
  });

  it('licenses a template whose placeholder sits inside a token', () => {
    // `id[<HEX>]` is what the masking chain writes; a compiler that only recognises
    // whole-token placeholders escaped the brackets and could never match.
    const lines = [
      'IOAPIC (id[0x08] address[0xfec00000] gsi_base[0])',
      'IOAPIC (id[0x09] address[0xfec01000] gsi_base[1])',
      'IOAPIC (id[0x0a] address[0xfec02000] gsi_base[2])',
    ];
    const pipeline = new LogParserPipeline();
    const clusters = clustersOf(pipeline, lines);
    const [clusterId, cluster] = [...clusters.entries()][0]!;

    expect(cluster.template).toContain('id[<HEX>]');
    expect(
      selectAdoptionTargets(
        cluster.template,
        [{ clusterId, members: cluster.lines }],
        pipeline.placeholderLexicon,
      ),
    ).toContain(clusterId);
  });

  it('lets a model answer reach a cluster the gate used to refuse', async () => {
    // The measured failure: HDFS templates carry `<BLOCK_ID>`, the gate read it as
    // literal text, so no answer was ever adopted — 16 of 16 clusters unreachable.
    const lines = Array.from(
      { length: 6 },
      (_unused, index) =>
        `Received block blk_100${index} of size ${100 + index} from 10.0.0.${index}`,
    );
    const provider = new FixedProvider('Received block <BLOCK_ID> of size <NUM> from <IP>');
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { templateReview: { enabled: false } } as never },
    });

    for (const line of lines) pipeline.parse(line);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBeGreaterThan(0);
    expect(pipeline.stats.refusedClusters).toBe(0);
  });
});

describe('generic text: markup stays literal', () => {
  it('keeps a stack frame distinguishable from its neighbour', () => {
    // Before the lexicon, `toAbstractTemplate` rewrote `<init>` to `<*>`, so these
    // two frames shared one abstract template and one event id.
    const init = new LogParserPipeline();
    const run = new LogParserPipeline();
    const a = init.parse('at java.lang.Thread.run(<init>)');
    const b = run.parse('at java.lang.Thread.run(Thread.java:748)');

    expect(a.abstractTemplate).toBe('at java.lang.Thread.run(<init>)');
    expect(b.abstractTemplate).not.toBe(a.abstractTemplate);
  });

  it('does not let a literal angle run match an arbitrary token', () => {
    const pipeline = new LogParserPipeline();
    pipeline.registry.register({ clusterId: 1, typedTemplate: 'marker <ok> ready' });

    const hit = pipeline.match('marker <ok> ready');
    const miss = pipeline.match('marker anything ready');

    expect(hit?.templateId).toBe(1);
    expect(miss).toBeNull();
  });

  it('keeps a status marker out of the abstract template', () => {
    const pipeline = new LogParserPipeline();
    const result = pipeline.parse('inconsistent nodesets node-160 0x0001edfe <ok>');
    expect(result.abstractTemplate).toContain('<ok>');
  });
});

describe('generic text: a custom masking chain is a first-class extension', () => {
  const ORDER_ID = new MaskingInstruction(String.raw`ord_[0-9a-f]{8}`, 'ORDER_ID');

  it('mines the chain’s own placeholder and licenses it', () => {
    const lines = Array.from(
      { length: 5 },
      (_unused, index) => `order ord_${String(index).padStart(8, '0')} shipped`,
    );
    const pipeline = new LogParserPipeline({
      drain: {
        maskingInstructions: [ORDER_ID],
        extendedMasking: false,
        simTh: 0.7,
        depth: 4,
        maxChildren: 100,
      },
    });

    const clusters = clustersOf(pipeline, lines);
    const [clusterId, cluster] = [...clusters.entries()][0]!;

    expect(cluster.template).toContain('<ORDER_ID>');
    expect(pipeline.placeholderLexicon.has('ORDER_ID')).toBe(true);
    expect(
      selectAdoptionTargets(
        cluster.template,
        [{ clusterId, members: cluster.lines }],
        pipeline.placeholderLexicon,
      ),
    ).toContain(clusterId);
  });

  it('normalises an invented placeholder name from a model answer', async () => {
    const provider = new FixedProvider('order <TICKET_KEY> shipped');
    const pipeline = new LogParserPipeline({
      llmProvider: provider,
      layers: { controlPlane: { templateReview: { enabled: false } } as never },
    });

    pipeline.parse('order 1001 shipped');
    pipeline.parse('order 1002 shipped');
    pipeline.parse('order 1003 shipped');
    await pipeline.flush();

    // `<TICKET_KEY>` is not in the vocabulary; installing it verbatim would fail
    // every gate silently, so it degrades to the wildcard it stands for.
    expect(pipeline.stats.adoptedClusters).toBeGreaterThan(0);
  });
});

/** A masking strategy that is not a regex: a dictionary of known service names. */
class DictionaryMasker extends AbstractMaskingInstruction {
  constructor(private readonly words: ReadonlySet<string>) {
    super('SERVICE');
  }

  mask(content: string, prefix: string, suffix: string): string {
    const placeholder = `${prefix}${this.maskName}${suffix}`;
    return content.replace(/\b\w+\b/g, (word) => (this.words.has(word) ? placeholder : word));
  }
}

describe('generic text: a masking strategy need not be a regex', () => {
  it('mines a placeholder produced by an abstract instruction and licenses it', () => {
    // drain-ts accepts any AbstractMaskingInstruction, so masking can be a
    // dictionary, a lookup or a model. The instruction names its own placeholder and
    // the vocabulary follows, with no edit to the compiler or the gates.
    const pipeline = new LogParserPipeline({
      drain: {
        maskingInstructions: [new DictionaryMasker(new Set(['billing', 'auth']))],
        extendedMasking: false,
        simTh: 0.7,
        depth: 4,
        maxChildren: 100,
      },
    });
    const lines = ['service billing started', 'service auth started'];
    const clusters = clustersOf(pipeline, lines);
    const [clusterId, cluster] = [...clusters.entries()][0]!;

    expect(clusters.size).toBe(1);
    expect(cluster.template).toBe('service <SERVICE> started');
    expect(pipeline.placeholderLexicon.has('SERVICE')).toBe(true);
    expect(
      selectAdoptionTargets(
        cluster.template,
        [{ clusterId, members: cluster.lines }],
        pipeline.placeholderLexicon,
      ),
    ).toContain(clusterId);
  });
});

describe('generic text: configuration points that must not be inert', () => {
  it('builds the language-aware tokenizer only when the layer asks for it', () => {
    // The layer used to be documented as on while nothing read it. With it on, a
    // whitespace-separated line must still produce exactly the same template.
    const plain = new LogParserPipeline();
    const detecting = new LogParserPipeline({
      layers: { tokenization: { languageDetection: true } },
    });

    expect(detecting.parse('user 1 logged in').template).toBe(
      plain.parse('user 1 logged in').template,
    );
  });

  it('mines the payload of a structured line through an adapter', () => {
    const adapter = new JsonLogAdapter();
    const pipeline = new LogParserPipeline({ adapter });
    const lines = [
      JSON.stringify({ time: 't1', level: 'INFO', message: 'user 1 logged in' }),
      JSON.stringify({ time: 't2', level: 'INFO', message: 'user 2 logged in' }),
    ];

    const first = pipeline.parse(lines[0]!);
    const second = pipeline.parse(lines[1]!);

    expect(first.template).toBe('user <NUM> logged in');
    expect(second.templateId).toBe(first.templateId);
  });

  it('segments text without spaces through an injected tokenizer', () => {
    const tokenizer = new MultiLangTokenizer();
    const pipeline = new LogParserPipeline({ tokenizer });
    const first = pipeline.parse('用户 1 登录成功');
    const second = pipeline.parse('用户 2 登录成功');

    expect(first.template.split(' ').length).toBeGreaterThan(2);
    expect(second.templateId).toBe(first.templateId);
  });

  it('matches template memory on preprocessed text', () => {
    // The data plane strips the request id before clustering; template memory used
    // to compare against the raw line and therefore never matched.
    const pipeline = new LogParserPipeline({
      layers: { dataPlane: { enabled: false } },
      drain: { preprocessor: (line: string) => line.replace(/^\[[0-9]+\]\s*/, '') },
    });
    pipeline.registry.register({ clusterId: 7, typedTemplate: 'user <*> logged in' });

    const result = pipeline.parse('[42] user alice logged in');

    expect(result.source).toBe('cache-hit');
    expect(result.templateId).toBe(7);
  });

  it('matches template memory when the tokenizer splits on a delimiter', () => {
    // Extra delimiters change the token count, so a whitespace-derived bucket key
    // sends every lookup to a bucket that does not exist.
    const pipeline = new LogParserPipeline({
      layers: { dataPlane: { enabled: false } },
      drain: { drainExtraDelimiters: [','] },
    });
    // The delimiter is consumed by the tokenizer, so the template is three tokens
    // while the raw line looks like one.
    pipeline.registry.register({ clusterId: 3, typedTemplate: 'alpha beta gamma' });

    const result = pipeline.parse('alpha,beta,gamma');

    expect(result.source).toBe('cache-hit');
    expect(result.templateId).toBe(3);
  });

  it('annotates parameters when a classifier is injected', () => {
    const pipeline = new LogParserPipeline({ classifier: new VariableTypeClassifier() });
    const result = pipeline.parse('connect from 10.0.0.1 port 8080');

    expect(result.parameters.length).toBeGreaterThan(0);
    expect(result.parameters.map((param) => param.type)).toContain('IP');
  });

  it('leaves parameters untyped when no classifier is injected', () => {
    const pipeline = new LogParserPipeline();
    const result = pipeline.parse('connect from 10.0.0.1 port 8080');
    expect(result.parameters.every((param) => param.type === undefined)).toBe(true);
  });

  it('reports the data plane’s normalisation, not the raw line', () => {
    const plane = new DrainDataPlane({ preprocessor: (line) => line.toUpperCase() });
    expect(plane.normalize('a, b')).toBe('A, B');
    expect(plane.preprocess('lower')).toBe('LOWER');
  });
});
