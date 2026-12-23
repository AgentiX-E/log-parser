/**
 * Adoption at the pipeline boundary.
 *
 * The unit test proves the rule; this one proves the *wiring*. It reproduces the
 * exact failure the first hybrid readback showed: one partition, two distinct
 * events, one model answer. Before per-cluster adoption, the answer was written
 * into both clusters and one event was reported under the other's template — a
 * silent accuracy loss that cost 14.4pp on HDFS in the measured run.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';
import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
} from '../../src/llm/ILLMProvider.js';

/**
 * A provider that answers every group with one fixed template.
 *
 * This is what an over-generalising model does in practice: shown a partition of
 * mixed misses, it returns the template of the dominant shape. A real model
 * produced exactly this class of answer in the measured run.
 */
class FixedTemplateProvider implements ILLMProvider, IBatchLLMProvider {
  readonly modelId = 'test/fixed';
  readonly supportsBatching = true as const;
  readonly calls = 0;

  constructor(private readonly template: string) {}

  async extractTemplate(): Promise<LlmTemplateResult> {
    return {
      template: this.template,
      variables: [],
      confidence: 0.9,
      usage: { promptTokens: 10, completionTokens: 5 },
    };
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    return {
      templates: groups.map(() => ({
        template: this.template,
        variables: [],
        confidence: 0.9,
      })),
      usage: { promptTokens: 10 * groups.length, completionTokens: 5 * groups.length },
    };
  }
}

// Two clusters that share every literal but the device. The shapes are close
// enough that a partitioner merges them and far enough that they are distinct
// events — which is exactly the situation that made whole-partition adoption
// destroy accuracy. The placeholders in the covering templates are deliberately
// non-adjacent: `PostProcessor` collapses `<*> <*>` into `<*>` (LogBatcher's CV
// rule), so an adjacent-pair template is not representable at all.
const A_LINES = Array.from({ length: 6 }, (_unused, index) => `disk read ${index} bytes from sda`);
const B_LINES = Array.from({ length: 6 }, (_unused, index) => `disk read ${index} bytes from sdb`);

function buildPipeline(template: string, simTh = 0.9, narrow = false): LogParserPipeline {
  return new LogParserPipeline({
    llmProvider: new FixedTemplateProvider(template),
    // A high similarity threshold keeps the two shapes in *separate* clusters;
    // merging them would destroy the very contrast this test is about.
    drain: { simTh, depth: 4, maxChildren: 100 },
    layers: {
      controlPlane: {
        enabled: true,
        // Default off, matching the product: the tests that price the opt-in
        // mechanism turn it on explicitly.
        narrowOnCompleteEvidence: narrow,
        // One partition for every miss: the worst case for adoption, and the case
        // DBSCAN produced whenever two shapes shared most of their literals.
        partitioning: { method: 'single', keepNoiseAsSingletons: true },
        sampling: { method: 'entropy-dpp', samplesPerBatch: 5 },
        batch: { maxSize: 50, maxWaitMs: 5000, maxClustersPerCall: 8 },
        selfReflection: { enabled: false, maxIterations: 3 },
      },
    },
  });
}

describe('LogParserPipeline — per-cluster adoption', () => {
  it('writes the answer only into the cluster it describes', async () => {
    const pipeline = buildPipeline('disk read <*> bytes from sda');
    pipeline.parseBatch([...A_LINES, ...B_LINES]);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.stats.refusedClusters).toBe(1);

    // The adopted event keeps the model's template…
    expect(pipeline.match('disk read 3 bytes from sda')?.abstractTemplate).toBe(
      'disk read <*> bytes from sda',
    );
    // …and the cluster the model did not describe is left exactly as Drain built it.
    expect(pipeline.match('disk read 3 bytes from sdb')?.abstractTemplate).toBe(
      'disk read <*> bytes from sdb',
    );
  });

  it('does not let a placeholder-only answer rename a sibling cluster', async () => {
    // Thunderbird's reasoner run: the answer for `sda1 sda2 sda3 sda4` was
    // `<*> <*> <*> <*>`. Every digit-bearing literal is a value the literal gate
    // licenses, so the answer was accepted into its own cluster — and the
    // placeholder-only template then matched every other 4-token line, turning
    // 105 correct lines into one collapsed event. A shape with no literal anchor
    // must not outrank a template Drain already holds for the line.
    const devices = Array.from({ length: 6 }, () => 'sda1 sda2 sda3 sda4');
    const sweeps = Array.from(
      { length: 6 },
      (_unused, index) => `[ib_sm_sweep.c:${1450 + index}]: No topology change`,
    );
    const crons = Array.from({ length: 6 }, () => '(root) CMD (run-parts /etc/cron.hourly)');
    const irqs = Array.from({ length: 6 }, (_unused, index) => `IRQ${index} used by override.`);
    const pipeline = buildPipeline('<*> <*> <*> <*>', 0.9);
    pipeline.parseBatch([...devices, ...sweeps, ...crons, ...irqs]);
    await pipeline.flush();

    expect(pipeline.match('[ib_sm_sweep.c:1455]: No topology change')?.abstractTemplate).toBe(
      '[ib_sm_sweep.c:<*>]: No topology change',
    );
    expect(pipeline.match('(root) CMD (run-parts /etc/cron.hourly)')?.abstractTemplate).toBe(
      '(<*>) CMD (run-parts <*>)',
    );
    // `drain.match` returns the placeholder-only cluster on a similarity tie; the
    // fallback must still find the literal cluster this line already belongs to.
    expect(pipeline.match('IRQ0 used by override.')?.abstractTemplate).toBe(
      'IRQ0 used by override.',
    );
  });

  it('refuses to unify two clusters by erasing a literal word the masker leaves alone', async () => {
    // The answer covers both clusters — every member matches it — but the only
    // thing it changes is `sda`/`sdb`, which the masking chain does not read as a
    // value. Measured on the four corpora where the hybrid used to lose, this is
    // the shape that cost the most: boolean words and event names were widened
    // into `<*>` and the annotation keeps them literal.
    const pipeline = buildPipeline('disk read <*> bytes from <*>');
    pipeline.parseBatch([...A_LINES, ...B_LINES]);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.stats.refusedClusters).toBe(2);
    expect(pipeline.match('disk read 3 bytes from sdb')?.abstractTemplate).toBe(
      'disk read <*> bytes from sdb',
    );
  });

  it('refuses an answer that matches nothing, instead of writing it anyway', async () => {
    const pipeline = buildPipeline('network timeout on <*>');
    pipeline.parseBatch([...A_LINES, ...B_LINES]);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.stats.refusedClusters).toBe(2);
    expect(pipeline.match('disk read 3 bytes from sda')?.abstractTemplate).toBe(
      'disk read <*> bytes from sda',
    );
    expect(pipeline.match('disk read 3 bytes from sdb')?.abstractTemplate).toBe(
      'disk read <*> bytes from sdb',
    );
  });

  it('refuses to widen a literal word the masking chain leaves alone', async () => {
    const lines = Array.from(
      { length: 6 },
      (_unused, index) => `updateDimmedActivatedHideSensitive overlap:false seq ${index}`,
    );
    // The model answers with the boolean widened to a wildcard. The masking
    // chain does not read `false` as a value, so the adoption gate refuses it and
    // the cluster keeps the literal its annotation carries.
    const pipeline = buildPipeline('updateDimmedActivatedHideSensitive overlap:<*> seq <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe(
      'updateDimmedActivatedHideSensitive overlap:false seq <*>',
    );
  });

  it('accepts a widening of a literal the masking chain reads as a value', async () => {
    const lines = Array.from(
      { length: 6 },
      () => 'worker listening on port service.requests.mapreduce',
    );
    const pipeline = buildPipeline('worker listening on port <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe('worker listening on port <*>');
  });

  it('accepts widening a digit-bearing literal the masker declines', async () => {
    const lines = Array.from({ length: 6 }, () => 'release v2. ready');
    const pipeline = buildPipeline('release <*> ready', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe('release <*> ready');
  });

  it('keeps a numbered interface name literal when the answer widens it', async () => {
    // Thunderbird DHCP: the model erased `via eth1` to `via <*>` (16 lines). `eth1`
    // is a numbered instance name, not a value; the digit licence exists for numbers
    // the masker declines (`v2.`, `16K`), not for device and interface names.
    const lines = Array.from({ length: 6 }, () => 'connection established via interface eth1');
    const pipeline = buildPipeline('connection established via interface <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe(
      'connection established via interface eth1',
    );
  });

  it('keeps a list of numbered device names literal', async () => {
    // Thunderbird's `sda1 sda2 sda3 sda4` became `<*> <*> <*> <*>`.
    const lines = Array.from({ length: 6 }, () => 'devices: sda1 sda2 sda3 sda4');
    const pipeline = buildPipeline('devices: <*> <*> <*> <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe('devices: sda1 sda2 sda3 sda4');
  });

  it('keeps a package name literal the masker would only mask outside its line', async () => {
    // HealthApp: the model answered `<*>` for `packageName = com.huawei.health`.
    // Masked alone the token reads as a hostname (`<HOSTNAME>`), which licensed the
    // erasure; masked in its line the data plane leaves it literal and the
    // annotation keeps it. A license minted out of context does not carry into one.
    const line = 'getBinderPackageName packageName = com.huawei.health';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline('getBinderPackageName packageName = <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe(line);
  });

  it('keeps a numbered interface token with its trailing colon literal', async () => {
    // Thunderbird DHCP: `via eth1:` is the interface name plus sentence punctuation,
    // and the annotation keeps both. The earlier numbered-name rule only saw the
    // bare `eth1` token and missed the colon form the corpus actually writes.
    const line =
      'DHCPREQUEST for 10.100.4.251 (10.100.0.250) from 00:11:43:e3:ba:c3 via eth1: unknown lease 10.100.4.251.';
    const answer = 'DHCPREQUEST for <*> (<*>) from <*> via <*>: unknown lease <*>.';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(answer, 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe(
      'DHCPREQUEST for <*> (<*>) from <*> via eth1: unknown lease <*>.',
    );
  });

  it('keeps a qualified class name literal even though it contains a digit', async () => {
    // Hadoop: `org.apache.hadoop.mapreduce.v2.api.MRClientProtocolPB` carries one
    // digit inside a dotted name, and the annotation keeps the whole identifier.
    // The digit licence is for numeric spellings the masker declines, not for a
    // qualified name.
    const line =
      'Adding protocol org.apache.hadoop.mapreduce.v2.api.MRClientProtocolPB to the server';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline('Adding protocol <*> to the server', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe(line);
  });

  it('refuses to collapse hyphen-grouped placeholders into one wildcard', async () => {
    // OpenStack: the engine's UUID-groups rule writes `network-vif-plugged:<*>-<*>-<*>-<*>-<*>`
    // to keep the five hyphen groups the annotation carries. The model answered
    // `network-vif-plugged:<*>`. The erasure check tested whether each literal
    // segment occurs *anywhere* in the proposal, and the hyphens already occur in
    // `network-vif-plugged`, so the stricter shape passed as a widening.
    const line =
      'Creating event network-vif-plugged:e3871ffd-5cd5-4287-bddd-3529f7b59515 for instance b9000564-fe1a-409b-b8cc-1e88b294cd1d';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline('Creating event network-vif-plugged:<*> for instance <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe(
      'Creating event network-vif-plugged:<*>-<*>-<*>-<*>-<*> for instance <*>',
    );
  });

  it('keeps a numbered framebuffer name literal', async () => {
    // Thunderbird's `probe of vesafb0` became `probe of <*>`.
    const lines = Array.from({ length: 6 }, () => 'probe of vesafb0');
    const pipeline = buildPipeline('probe of <*>', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe('probe of vesafb0');
  });

  it('keeps a one-letter numbered name literal when only its digit is widened', async () => {
    // Android: the model answered `START u<*> …` for `START u0 …`. The literal chunk
    // is the whole numbered name, so the name rule must see `u0`, not the `0` the
    // wildcard captured.
    const line = 'START u0 {cmp=com.tencent.mm/.ui.LauncherUI} from uid 10112 on display 0';
    const answer = 'START u<*> {cmp=<*>} from uid <*> on display <*>';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(answer, 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe(
      'START u0 {cmp=<*> from uid <*> on display <*>',
    );
  });

  it('still licenses a multi-digit identifier as a value', async () => {
    // HPC's `storage1231` is annotated `<*>`; a numbered instance ends in one
    // digit (`eth1`, `sda1`, `vesafb0`), so a multi-digit stem stays a value.
    const line = 'ClusterFileSystem: There is no server for ServerFileSystem domain storage1231';
    const answer = 'ClusterFileSystem: There is no server for ServerFileSystem domain <*>';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(answer, 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(line)?.abstractTemplate).toBe(answer);
  });

  it('licenses a numbered name again when the switch is off', async () => {
    const lines = Array.from({ length: 6 }, () => 'connection established via interface eth1');
    const pipeline = new LogParserPipeline({
      llmProvider: new FixedTemplateProvider('connection established via interface <*>'),
      drain: { simTh: 0.9, depth: 4, maxChildren: 100 },
      layers: {
        controlPlane: {
          enabled: true,
          partitioning: { method: 'single', keepNoiseAsSingletons: true },
          sampling: { method: 'entropy-dpp', samplesPerBatch: 5 },
          batch: { maxSize: 50, maxWaitMs: 5000, maxClustersPerCall: 8 },
          selfReflection: { enabled: false, maxIterations: 3 },
          numberedNamesAreLiterals: false,
        },
      },
    });
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(lines[0]!)?.abstractTemplate).toBe(
      'connection established via interface <*>',
    );
  });

  it('counts nothing when there is no provider', () => {
    const pipeline = new LogParserPipeline();
    pipeline.parseBatch([...A_LINES, ...B_LINES]);
    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.stats.refusedClusters).toBe(0);
  });

  /**
   * The regression that made the hybrid readback lose 67pp on HDFS.
   *
   * One cluster whose device varies, and an answer that picks one of the observed
   * devices as a literal. Every member the answer claims to cover does belong to the
   * family, so the coverage gate passes; what the answer actually does is trade a
   * wildcard for a literal, and the only evidence for that trade is the sample it
   * came from. This test pins the refusal.
   */
  it('refuses an answer that narrows a wildcard, though it covers every member', async () => {
    const mixed = ['sda', 'sdb', 'nvme0n1', 'sdc', 'sdd', 'sde'].flatMap((device) =>
      Array.from({ length: 2 }, (_unused, index) => `disk read ${index} bytes from ${device}`),
    );
    // A tolerant threshold puts every device variant in one cluster, so the cluster's
    // own template is the one that already wildcards the device.
    const pipeline = buildPipeline('disk read <*> bytes from sda', 0.4);
    pipeline.parseBatch(mixed);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.stats.refusedClusters).toBe(1);
    expect(pipeline.match('disk read 1 bytes from sdb')?.abstractTemplate).toBe(
      'disk read <*> bytes from <*>',
    );
  });

  it('adopts a narrowing when every line the cluster holds carries the literal', async () => {
    // A masked value can be a constant the masker could not know (`service.requests.mapreduce`
    // looks like a hostname to the masker). With complete evidence every member carries it, so the
    // template that names it describes all of them.
    const line = 'Logging to service.requests.mapreduce is not defined';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(line, 0.9, true);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(line)?.abstractTemplate).toBe(line);
  });

  it("refuses the model's structured-ID narrowing under the shipped default", async () => {
    // Spark: the model answers `attempt_<NUM>_<NUM>_m_<NUM>_<NUM>: Committed` for a
    // cluster whose engine template is `<COMPOSITE_ID>: Committed`. Every member
    // matches it and the evidence is complete, so the opt-in switch accepts it — and
    // the annotation masks the whole attempt id as `<*>`, costing 30 Spark lines.
    // That is why complete-evidence narrowing ships off.
    const line = 'attempt_201706092018_0024_m_000004_1026: Committed';
    const answer = 'attempt_<NUM>_<NUM>_m_<NUM>_<NUM>: Committed';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(answer, 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe('<*>: Committed');
  });

  it('admits that narrowing only when the opt-in switch is turned on', async () => {
    const line = 'attempt_201706092018_0024_m_000004_1026: Committed';
    const answer = 'attempt_<NUM>_<NUM>_m_<NUM>_<NUM>: Committed';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(answer, 0.9, true);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(1);
    expect(pipeline.match(line)?.abstractTemplate).toBe('attempt_<*>_<*>_m_<*>_<*>: Committed');
  });

  it('refuses that narrowing when a member spells the value differently', async () => {
    const lines = [
      ...Array.from({ length: 5 }, () => 'Logging to service.requests.mapreduce is not defined'),
      'Logging to other.host.example is not defined',
    ];
    const pipeline = buildPipeline(
      'Logging to service.requests.mapreduce is not defined',
      0.7,
      true,
    );
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(
      pipeline.match('Logging to service.requests.mapreduce is not defined')?.abstractTemplate,
    ).toBe('Logging to <*> is not defined');
  });

  it('keeps narrowing off under its switch', async () => {
    const line = 'Logging to service.requests.mapreduce is not defined';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = new LogParserPipeline({
      llmProvider: new FixedTemplateProvider(line),
      drain: { simTh: 0.9, depth: 4, maxChildren: 100 },
      layers: {
        controlPlane: {
          enabled: true,
          narrowOnCompleteEvidence: false,
          partitioning: { method: 'single', keepNoiseAsSingletons: true },
          sampling: { method: 'entropy-dpp', samplesPerBatch: 5 },
          batch: { maxSize: 50, maxWaitMs: 5000, maxClustersPerCall: 8 },
          selfReflection: { enabled: false, maxIterations: 3 },
        },
      },
    });
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
  });

  it('withdraws a narrowed template when a later line does not fit it', async () => {
    // Streaming: the narrowed template was proved on the six lines seen. A seventh
    // line with a different hostname masks to the same placeholder and joins the
    // Drain cluster without widening it; the narrowed template must not deny a line
    // the pipeline itself parsed.
    const line = 'Logging to service.requests.mapreduce is not defined';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline(line, 0.7, true);
    pipeline.parseBatch(lines);
    await pipeline.flush();
    expect(pipeline.match(line)?.abstractTemplate).toBe(line);

    const laterLine = 'Logging to other.host.example is not defined';
    const later = pipeline.parse(laterLine);
    expect(later.abstractTemplate).toBe('Logging to <*> is not defined');
    expect(pipeline.match(laterLine)?.abstractTemplate).toBe('Logging to <*> is not defined');
  });

  it('keeps a slash-joined digit literal the member line leaves unmasked', async () => {
    // Linux regression line from the 51326585950 hybrid readback: the model erased
    // `4G/4G` into `<*>G/<*>G` although the member line masks the token unchanged;
    // the annotation keeps `4G/4G` literal and replaces only the trailing address.
    const line = 'mapped 4G/4G trampoline to ffff3000.';
    const lines = Array.from({ length: 6 }, () => line);
    const pipeline = buildPipeline('mapped <*>G/<*>G trampoline to <*>.', 0.9);
    pipeline.parseBatch(lines);
    await pipeline.flush();

    expect(pipeline.stats.adoptedClusters).toBe(0);
    expect(pipeline.match(line)?.abstractTemplate).toBe('mapped 4G/4G trampoline to <*>.');
  });
});
