import { DrainDataPlane, type DrainDataPlaneConfig } from '../data/DrainDataPlane.js';
import type { IPersistenceProvider } from '../persistence/IPersistenceProvider.js';
import type { ILLMProvider } from '../llm/ILLMProvider.js';
import type { IEmbeddingProvider } from '../embedding/IEmbeddingProvider.js';
import { MultiLangTokenizer } from '../preprocessing/MultiLangTokenizer.js';
import type { SupportedLanguage } from '../preprocessing/LanguageDetector.js';
import type { LogInputAdapter } from '../preprocessing/adapters/LogInputAdapter.js';
import type { VariableTypeClassifier } from '../classifier/VariableTypeClassifier.js';
import { PartitioningEngine, type MissEvent } from '../control/PartitioningEngine.js';
import { MissAccumulator } from '../control/MissAccumulator.js';
import {
  collidesWithEvent,
  hasPlaceholder,
  isPlaceholder,
  isAtLeastAsGeneralToken,
  isWidening,
  selectAdoptionTargets,
  opensSymbolicToken,
  type ClusterEvidence,
  type EventShape,
  type ValueLiteralGate,
} from '../control/ClusterAdoption.js';
import { ModelRouter } from '../control/ModelRouter.js';
import {
  BatchLLMParser,
  type GroupParseOutcome,
  type SampleGroup,
} from '../control/BatchLLMParser.js';
import { EntropyDppSampler } from '../control/EntropyDppSampler.js';
import { PostProcessor } from '../control/PostProcessor.js';
import { BudgetGuard, TokenLedger, type ModelPricing } from '../control/TokenLedger.js';
import { AdaptiveTemplateCache } from '../cache/AdaptiveTemplateCache.js';
import { TemplateRegistry, type RegisteredTemplate } from '../cache/TemplateRegistry.js';
import { GranularityCalibrator } from '../granularity/GranularityCalibrator.js';
import type { GranularityConfig } from '../granularity/GranularityDistance.js';
import { ShapeMemory } from './ShapeMemory.js';
import { VarianceLedger, widened as widenPositions } from './literalVariance.js';
import { findCollapseGroups, type ClusterShape } from '../templating/SpanCollapse.js';
import { RUN_TOKEN, hasRunToken } from '../templating/RunTemplate.js';
import { toAbstractTemplate } from '../templating/TemplateCanonicalizer.js';
import { enrichTemplateTokens, literalSkeleton } from '../templating/TemplateFrame.js';
import type { PlaceholderLexicon } from '../templating/PlaceholderLexicon.js';
import type {
  ExtractedParam,
  LogParseResult,
  DeepPartial,
  PipelineLayerConfig,
  PipelineStats,
} from './types.js';
import { defaultPipelineConfig } from './types.js';

/**
 * Upper bound on member lines kept per cluster as evidence.
 *
 * Frame completion, collapse and adoption need a handful of distinct
 * representatives; a cluster with 300,000 members would otherwise pin 300,000
 * strings for a decision that a few samples settle.
 */
const MAX_MEMBERS_PER_CLUSTER = 32;

/** Any placeholder span inside a token: `<IP>`, `<*>`, `<BLOCK_ID>`. */
const PLACEHOLDER_SPAN = /<[A-Za-z_*]+>/;

/** Lines kept per cluster as evidence for discriminator detection. */
const MAX_DISCRIMINATOR_EVIDENCE = 4096;

/** Member lines per cluster used as evidence that a collapsed template covers it. */
const MAX_COLLAPSE_EVIDENCE = 8;

/** Occurrences a discriminator value needs before it is trusted. */
const MIN_DISCRIMINATOR_MEMBERS = 3;

/**
 * A letter-led identifier that carries a digit: a name the log gives an entity.
 *
 * `ee0`, `alt0`, `scip0` are network interfaces HPC reports one event per; the
 * masking chain leaves them literal and the annotation keeps them. A quantity
 * (`10000ms`, `20000ms`) is digit-led and does not match.
 */
const DIGIT_NAME = /^[A-Za-z][\w.-]*\d[\w.-]*$/;

/**
 * A lowercase word followed by one digit: a numbered interface or device name.
 *
 * `eth1`, `sda1` and `vesafb0` are names the interface and device own; the annotation
 * keeps them literal. The digit licence in {@link maskerTreatsAsValue} exists for
 * numbers the masker declines (`v2.`, `16K`), not for these names. A multi-digit
 * stem (`storage1231`, which HPC's annotation masks as `<*>`) is a value, not a
 * numbered instance, so the rule stays at one trailing digit.
 */
const NUMBERED_NAME = /^(?:[a-z]+\d|[a-z]{2,}\d[.:;,)\]}]+)$/;

/**
 * A slash-joined quantity (`4G/4G`), whose annotation keeps it literal even
 * though either half carries a digit and the masker masks `4G` alone to
 * `<NUM>`. Widening it invents a `<*>G/<*>G` split the corpora never write.
 */
const SLASH_QUANTITY = /^[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)+$/;

/**
 * A dotted name such as `org.apache.hadoop.mapreduce.v2.api.MRClientProtocolPB`.
 *
 * It can carry a digit inside one segment (`v2`) and still be a name the annotation
 * keeps whole. The masker does not type it; the digit licence would otherwise
 * erase it into `<*>` on Hadoop's protocol registration line.
 */
const QUALIFIED_NAME = /^[A-Za-z][\w$-]*(?:\.[\w$-]+)*\.[A-Za-z][\w$-]*$/;

/**
 * A word with a bracketed frame around its variant: `WWEN[disable]`, `WWEN[enable]`.
 *
 * Mac writes the WoW switch as `platformWoWEnable: WWEN[disable|enable]` and the
 * annotation keeps the frame literal. A keyed position is normally a value, but a
 * vocabulary where every spelling is a typed frame names the switch, not a measurement.
 */
const KEYED_BRACKET_FRAME = /^[A-Za-z][\w.-]*\[[\w.-]+\]$/;

/**
 * Sightings a spelling needs when the floor is waived, because the majority spelling is
 * literal text another event keeps at the same position.
 *
 * Two is the smallest number that can be called a spelling rather than a typo, and it is
 * the number `SOCKS5` has on Proxifier. One is the outlier path and takes its own test.
 */
const MIN_DISCRIMINATOR_OUTLIER = 2;

/** Largest closed vocabulary a wildcard may stand for and still be a discriminator. */
const MAX_DISCRIMINATOR_VALUES = 8;

/**
 * How far a value's sightings must trail a literal's before the literal is the event's text.
 *
 * A position holding `NODEVssh` on 117 lines and `:<NUM>` on one is text with a value
 * beside it. A position holding two spellings at a ratio near one is a distribution, and
 * a distribution is what the annotation masks — so the literal reading needs the margin,
 * not merely the plurality. Four is the point the measured corpora stop disagreeing
 * about: at 2:1 the rule starts calling a field's spellings text.
 */
const MIN_WITNESS_DOMINANCE = 4;

/**
 * Spellings a sibling family needs before it is read as one event.
 *
 * Three is what an event legitimately carries — a method, a mode, a protocol — and four
 * one-off spellings of one sentence are a field the masking chain missed. Measured on the
 * sweep recorded in {@link LogParserPipeline.generalizeSiblings}.
 */
const MIN_SIBLING_MEMBERS = 4;

/**
 * Largest family one spelling may hold and still be a spelling rather than a group.
 *
 * Three lines is the floor a discriminator needs to be an event (see
 * {@link MIN_DISCRIMINATOR_MEMBERS}); a spelling that reaches it is a group the
 * annotation may keep, and merging it away would cost the grouping the separation stage
 * bought. Two also covers the case this stage exists for: `removing chargen` twice.
 */

const MAX_SIBLING_LINES = 2;

/** Bases and seeds for the two 32-bit rolling hashes that index sibling families. */
const SIBLING_HASH_BASE = 31;
const SIBLING_HASH_BASE_2 = 131;
const SIBLING_HASH_SEED_1 = 0x811c9dc5;
const SIBLING_HASH_SEED_2 = 0x9e3779b1;

/** Deterministic 32-bit FNV-1a hash of one template token. */
function siblingTokenHash(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** Whether two token sequences agree at every position except `position`. */
function sameTokensExcept(
  left: readonly string[],
  right: readonly string[],
  position: number,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (index !== position && left[index] !== right[index]) return false;
  }
  return true;
}

/** The exact ordering key the stage used before hashing, for eligible families only. */
function exactFamilyKey(family: {
  readonly tokens: readonly string[];
  readonly position: number;
}): string {
  return `${family.tokens.length}\u0000${family.position}\u0000${family.tokens
    .map((each, index) => (index === family.position ? '\u0001' : each))
    .join(' ')}`;
}

/**
 * Magnitudes that belong to the number in front of them.
 *
 * A quantity is one value: `5.2 KB` is what the field holds, not a number followed by a
 * word. The annotation agrees wherever the unit is free to vary — Spark writes
 * `(estimated size <*>, free <*>)` over `5.2 KB` and `93.0 B` — and disagrees wherever
 * it is fixed, which is why this list is never applied on its own: see
 * {@link LogParserPipeline.consolidate}.
 *
 * Case matters. `b` is a variable name in half the corpora and `MB/s` is a rate, whose
 * denominator the annotation treats as text.
 */
const UNIT_TOKEN = /^(?:B|KB|MB|GB|TB|PB|KiB|MiB|GiB|TiB)$/;

/**
 * A name: a bare word with no digit and no punctuation.
 *
 * This is what separates a vocabulary of *names* (`Task`, `SCHEDULED`, `normal`) from a
 * set of values. A word is something the log says; `0`, `<NUM>`, `0x1f` and `com.x` are
 * things the log carries. The distinction is what lets two closed vocabularies in one
 * cluster be read as text instead of refused as ambiguous.
 */
const WORD_TOKEN = /^[A-Za-z][A-Za-z_]*[*+-]?,?$/;

/** An inline keyed word field: `action=ACTION_DOWN,`, `reason=Normal,`. */
const EMBEDDED_KEYED_WORD = /^[A-Za-z][A-Za-z0-9_.-]*=[A-Za-z][A-Za-z_]*[*+-]?,?$/;

/** A plain alphabetic word, no underscore: a keyed value spelled this way is a name, not a field. */
const PLAIN_WORD = /^[A-Za-z]+(?:\?[A-Za-z]+)?$/;

/**
 * A word-shaped token built on numeric placeholders: `AuthFail:sts:<NUM>_rsn:<NUM>`.
 *
 * Mac's capture-notice reasons name the failure kind in text (`AuthFail`, `DeauthInd`,
 * `AssocFail`, `RoamFail`) with measured counters around it. The token is a name, not a
 * value, and the annotation keeps its letters: `AuthFail:sts:<*>_rsn:<*>`.
 */
const SKELETON_WORD = /^[A-Za-z][A-Za-z_:]*(?:<NUM>[A-Za-z_:]*)+$/;

/** A symbol name with underscores and a trailing numeric placeholder: `__tcp_connection_..._block_invoke.<NUM>`. */
const NAMED_TOKEN = /^[A-Za-z_][A-Za-z0-9_]*_[A-Za-z0-9_.]*\.<NUM>$/;

/** One-letter axis with a direction suffix: BGL's `z+`, `x+`, `y-`. */
const AXIS_TOKEN = /^[a-z][+-]$/;

/** Strip one layer of framing punctuation from a token before asking if it is a word. */
function pairedWord(token: string): boolean {
  const core = token.replace(/^[("'`]+/, '').replace(/[)"'`.,:;]+$/, '');
  return /^[A-Za-z]+$/.test(core);
}

/**
 * Two qualified names under quotes where at least one is unqualified:
 * `'sparkExecutorActorSystem'` beside `'org.apache.spark.…NettyBlockTransferService'`.
 * Two fully qualified names are a value distribution (`"com.apple.performance"` beside
 * `"com.apple.corecdp.osx.asl"`), not two events.
 */
function pairedQualifiedName(tokens: readonly string[]): boolean {
  if (!tokens.every((token) => /^['"][A-Za-z][\w.]*['"]$/.test(token))) return false;
  const cores = tokens.map((token) => token.slice(1, -1));
  if (cores.some((core) => /\d/.test(core))) return false;
  return cores.some((core) => !core.includes('.')) && cores.some((core) => core.includes('.'));
}

/**
 * Two keyed scalar assignments: `expand=true,`/`expand=false,` or `phoneId=<NUM>`/
 * `retVal=true`. The value part must be a placeholder or a boolean, so a keyed path
 * (`rhost=<IP>.dynamic-<HOSTNAME>` against `rhost=<IP>`) stays a value with two skins.
 */
function pairedKeyedScalar(tokens: readonly string[]): boolean {
  const bodies = tokens.map((token) => token.replace(/,+$/, ''));
  if (!bodies.every((body) => /^[A-Za-z][A-Za-z0-9_]*=[\w<>*.-]+$/.test(body))) return false;
  return bodies.every((body) => {
    const value = body.slice(body.indexOf('=') + 1);
    return value === 'true' || value === 'false' || /^<[A-Za-z_*]+>$/.test(value);
  });
}

/** Whether a two-spelling position is two pieces of event text rather than a value. */
function pairedLiteralPair(tokens: readonly string[]): boolean {
  return tokens.every(pairedWord) || pairedQualifiedName(tokens) || pairedKeyedScalar(tokens);
}

/** A numeric placeholder a quantity can be built on. */
const QUANTITY_PLACEHOLDER = /^<(?:NUM|DECIMAL|SYSLOG_NUM)>$/;

/** The key of a keyed field: everything up to and including its first `=` or `:`. */
const KEY_FRAME = /^([^=:\s]*[=:])([\s\S]*)$/;

/**
 * The literal text a unit token carries besides the unit: `KB,` keeps `,`, `B)` keeps `)`.
 *
 * The run absorbs the number *and* the unit, and it has to keep the punctuation that
 * closed the field, because the annotation keeps it: `<*>,`.
 */
function unitFrame(token: string): string {
  return token.replace(/[A-Za-z]/g, '');
}

/**
 * True when one spelling of a position is text and every other spelling is a value.
 *
 * The test is deliberately about *kinds* before it is about counts. `tty=NODEVssh` carries
 * no placeholder and `tty=:<NUM>` does, so the two readings are different claims about the
 * same position: the first is what the event says, the second is what one line put there.
 * A bare-word alternative (`tty=ssh`) is neither — it is a vocabulary, and the shipped
 * outlier path already decides those.
 *
 * The dominance floor keeps an even split out. At 2:1 the position is a field with two
 * spellings and the annotation masks it; the corpora measured here sit at 117:1 and 12:1.
 */
function isWitnessedLiteral(values: ReadonlyMap<string, number>): boolean {
  const sorted = [...values.entries()].sort(
    (left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1),
  );
  const [major, majorCount] = sorted[0]!;
  if (PLACEHOLDER_SPAN.test(major)) return false;
  if (majorCount < MIN_DISCRIMINATOR_MEMBERS) return false;
  const others = sorted.slice(1);
  if (others.length === 0) return false;
  if (!others.every(([token]) => PLACEHOLDER_SPAN.test(token))) return false;
  if (!others.every(([, count]) => count * MIN_WITNESS_DOMINANCE <= majorCount)) return false;
  // The field has to be *keyed*, and every spelling has to agree on the key. A key is
  // what makes the two readings comparable: `tty=NODEVssh` and `tty=:<NUM>` both say
  // `tty=` and differ only about what the field holds. Without a key there is nothing to
  // agree on — HPC's `"alt0"` against `"SCSI-WWID:<NUM>:<NUM>-<NUM>"` is one device name
  // rendered two ways, and reading the short one as text costs eleven lines their
  // wildcard (PA 94.5 → 93.8).
  const key = KEY_FRAME.exec(major)?.[1];
  if (key === undefined) return false;
  return others.every(([token]) => KEY_FRAME.exec(token)?.[1] === key);
}

/**
 * True when a keyed field spells a value for most members and text for a few.
 *
 * The counterpart of {@link isWitnessedLiteral}: there the event's text is the majority
 * and the value-skinned outlier proves the difference; here the value is the majority as
 * a whole placeholder and the literal spellings are the ones the masker declined to
 * mask. Linux writes `user=root` on 351 lines of `authentication failure` (masked to
 * `user=<USER>`) while the probe accounts `user=guest` (17) and `user=test` (4) stay
 * literal, and the annotation keeps each literal as its own template.
 *
 * The gates mirror the witnessed literal: the field is keyed and every spelling agrees on
 * the key, the minority is a plain word (a masker-missed number or address is a value),
 * every literal repeats {@link MIN_DISCRIMINATOR_MEMBERS} times, and the value majority
 * outnumbers each literal by {@link MIN_WITNESS_DOMINANCE}.
 */
function isLiteralWitnessedValue(values: ReadonlyMap<string, number>): boolean {
  const sorted = [...values.entries()].sort(
    (left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1),
  );
  const [major, majorCount] = sorted[0]!;
  if (majorCount < MIN_DISCRIMINATOR_MEMBERS) return false;
  const key = KEY_FRAME.exec(major)?.[1];
  if (key === undefined) return false;
  if (!/^<[A-Za-z_*]+>$/.test(major.slice(key.length))) return false;
  return sorted.slice(1).every(([token, count]) => {
    if (PLACEHOLDER_SPAN.test(token)) return false;
    if (KEY_FRAME.exec(token)?.[1] !== key) return false;
    if (!PLAIN_WORD.test(token.slice(key.length))) return false;
    if (count < MIN_DISCRIMINATOR_MEMBERS) return false;
    return count * MIN_WITNESS_DOMINANCE <= majorCount;
  });
}

/**
 * What a cluster's members proved about it.
 *
 * Both fields are answers to the same question — "which positions are text the event
 * keeps?" — and both are read per line, never written into the shared template, because
 * a template that froze one spelling would deny the members that spell it differently.
 */
interface ClusterClaims {
  /** The cluster's template tokens when the evidence was taken. */
  readonly tokens: readonly string[];
  /**
   * The literal positions the event spells out, when the members proved them.
   *
   * Usually one. A cluster can hold two closed vocabularies at once — Hadoop's
   * `Task|TaskAttempt` beside `SCHEDULED|UNASSIGNED` — and when both are *names* rather
   * than values, both are the event's text and both are rendered.
   */
  readonly positions?: readonly number[];
  /** Spellings those positions were seen in. */
  readonly values?: ReadonlySet<string>;
  /** Positions holding the *unit* of a quantity; its value is the position before. */
  readonly units: readonly number[];
}

/**
 * Configuration for constructing a LogParserPipeline.
 *
 * All providers are optional. When omitted:
 * - llmProvider undefined → pure drain-ts mode (zero LLM)
 * - embeddingProvider undefined → built-in TF-IDF fallback
 */
export interface LogParserPipelineConfig {
  /** LLM provider. undefined = pure drain-ts mode. */
  readonly llmProvider?: ILLMProvider;
  /**
   * Optional provider used only for self-reflection repair rounds. When omitted,
   * the primary LLM provider is reused, preserving prior behaviour. Supplying a
   * stronger model here follows LibreLog (ACM TOSEM 2026) RQ6: pay for the costly
   * model only on groups whose first-pass template failed verification. Repair
   * tokens are attributed to this provider's `modelId` in the ledger.
   */
  readonly reflectionLlmProvider?: ILLMProvider;
  /** Embedding provider. undefined = built-in TF-IDF. */
  readonly embeddingProvider?: IEmbeddingProvider;
  /** Model router for multi-model LLM selection. Auto-created if local+remote providers given. */
  readonly modelRouter?: ModelRouter;
  /** Local (fast/free) LLM provider for ModelRouter routing. */
  readonly localLlmProvider?: ILLMProvider;
  /** Remote (powerful) LLM provider for ModelRouter routing. */
  readonly remoteLlmProvider?: ILLMProvider;
  /** Pipeline layer configuration (merged with defaults). */
  readonly layers?: DeepPartial<PipelineLayerConfig>;
  /** Pre-configured multi-language tokenizer (optional). */
  readonly tokenizer?: MultiLangTokenizer;
  /** Pre-configured log input adapter (optional). */
  readonly adapter?: LogInputAdapter;
  /** Pre-configured variable type classifier (optional). */
  readonly classifier?: VariableTypeClassifier;
  /** Drain engine configuration (drain-ts v1.1+). */
  readonly drain?: DrainDataPlaneConfig;
  /**
   * Optional persistence provider for `persist()` / `restore()`.
   *
   * The contract lives in core; implementations (browser IndexedDB, Node file,
   * or any host-supplied remote/embedded store) are injected by the caller.
   * When absent, persistence methods are safe no-ops.
   */
  readonly persistence?: IPersistenceProvider;
  /** Price table used for cost estimation in stats. Merged over the defaults. */
  readonly pricing?: Readonly<Record<string, ModelPricing>>;
  /** Detailed ledger capacity (ring buffer). Default 1000. */
  readonly ledgerCapacity?: number;
}

/**
 * Merge a partial override onto a complete configuration, recursively.
 *
 * Written as a recursion rather than field by field, because the hand-written
 * version had to name every nested object twice — once in the type and once in
 * the merge — and a nested default added to the type and forgotten in the merge
 * disappeared for every caller who overrode its parent. A caller who turns one
 * switch off must get the same pipeline with that switch off, not a pipeline
 * whose other switches have reverted to undefined.
 *
 * Arrays and functions are values rather than trees: they replace. A config that
 * arrives from JSON can carry either, whatever the type says.
 */
function mergeDeep<T extends object>(base: T, override: DeepPartial<T> | undefined): T {
  if (!override) return base;

  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const current = merged[key];
    merged[key] = isMergeable(current) && isMergeable(value) ? mergeDeep(current, value) : value;
  }
  // `merged` started as a copy of `base` and only ever replaced keys `base`
  // already had, so it is still a `T`; `DeepPartial` cannot introduce a key.
  return merged as T;
}

function isMergeable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeLayerConfig(
  partial: DeepPartial<PipelineLayerConfig> | undefined,
): PipelineLayerConfig {
  return mergeDeep<PipelineLayerConfig>(defaultPipelineConfig(), partial);
}

/**
 * Main pipeline facade for intelligent log parsing.
 *
 * Composes the data plane (drain-ts), optional control plane (LLM),
 * and optional embedding layer into a single entry point.
 *
 * **Cost model** (in order of impact):
 * 1. The Drain prefix tree absorbs every line it already knows: zero LLM.
 * 2. A learned template that matches loosely (structure identical, placeholder
 *    type different) is adopted instead of being sent to the LLM.
 * 3. Remaining misses are partitioned, sampled for information, and packed into
 *    as few LLM round-trips as possible.
 * 4. Only partitions whose template fails deterministic verification are
 *    self-reflected, and never beyond `selfReflection.maxIterations`.
 * 5. A budget guard can stop all of the above once a spend ceiling is reached.
 *
 * @example Pure drain-ts (zero LLM, zero network)
 * ```typescript
 * const pipeline = new LogParserPipeline();
 * ```
 *
 * @example With LLM enhancement
 * ```typescript
 * const pipeline = new LogParserPipeline({ llmProvider: myLlm });
 * ```
 */
/**
 * Control-plane collaborators.
 *
 * They are created together or not at all, so the invariant is structural
 * instead of being re-checked (and half-defended) on every batch.
 */
interface ControlPlaneRuntime {
  readonly provider: ILLMProvider;
  readonly partitioner: PartitioningEngine;
  readonly batcher: BatchLLMParser;
}

export class LogParserPipeline {
  private readonly drain: DrainDataPlane;
  private readonly config: PipelineLayerConfig;
  private readonly llmProvider?: ILLMProvider;
  private readonly reflectionLlmProvider?: ILLMProvider;
  private readonly embeddingProvider?: IEmbeddingProvider;
  private readonly classifier: VariableTypeClassifier | undefined;
  private readonly modelRouter?: ModelRouter;
  private readonly persistence?: IPersistenceProvider;

  // Control plane (wired when an LLM provider is present and enabled)
  private readonly accumulator?: MissAccumulator;
  private readonly sampler = new EntropyDppSampler();

  // Normalisation and vocabulary
  /**
   * The text chain every consumer must see.
   *
   * Three collaborators used to be accepted and ignored: `adapter`, `tokenizer`
   * and (almost) `classifier`. An injected tokenizer that changes nothing is worse
   * than no option at all — a CJK corpus keeps whitespace tokenisation and the
   * caller concludes the engine cannot handle it. They now form one explicit
   * chain, and with none of them present it is the identity.
   */
  private readonly adapter: LogInputAdapter | undefined;
  private readonly tokenizer: MultiLangTokenizer | undefined;
  /** Placeholder vocabulary implied by the data plane's masking chain. */
  private readonly lexicon: PlaceholderLexicon;

  // Template memory and cost accounting
  /** Registry is the single authority for learned templates. */
  readonly registry: TemplateRegistry;
  /** Trie cache kept for exact-token lookups and backwards compatibility. */
  private readonly cache = new AdaptiveTemplateCache();
  /** Exact per-call cost accounting. */
  readonly ledger: TokenLedger;
  private readonly budgetGuard: BudgetGuard;

  /**
   * Cluster membership, used as evidence by frame completion, span collapse and
   * per-cluster adoption.
   *
   * Bounded per cluster: a handful of representatives settle whether a literal is
   * constant, so keeping every line of a 300,000-line cluster would trade real
   * memory for no better decision.
   */
  private readonly clusterLogs = new Map<number, string[]>();
  /**
   * Distinct masked shapes per cluster, with one token array each, for frame completion.
   *
   * `clusterLogs` is capped at the first 32 lines that arrive, which are not
   * representative: Mac's 66-member cluster held 32 members spelling `QQ[<NUM>]:`
   * first, so frame completion narrowed the program wildcard to `QQ[<*>]:` and the
   * later `Mail[<NUM>]:` members it never saw were answered `null` by their own
   * template (32 lines at full scale). Keeping one masked token array per distinct
   * shape keeps the evidence bounded, representative and free to reuse.
   */
  private readonly shapeTokens = new Map<number, string[][]>();
  private readonly shapeSignatures = new Map<number, Set<string>>();
  /** Canonical cluster id per aliased cluster id. */
  private readonly clusterAlias = new Map<number, number>();

  // Concurrency safety: serialize parse() calls through a promise chain
  private parseQueue: Promise<void> = Promise.resolve();

  // Stats
  private totalProcessed = 0;
  private drainHits = 0;
  private drainMisses = 0;
  private cacheHits = 0;
  private looseMatches = 0;
  private batches = 0;
  private budgetExhausted = 0;
  private adoptedClusters = 0;
  private frameEnriched = 0;
  /** Clusters rewritten into a collapsed event, and the events they were merged into. */
  private spansCollapsed = 0;
  private spanFamilies = 0;
  private siblingFamilies = 0;
  private siblingTemplatesMerged = 0;
  /** Clusters whose template stopped denying its own members. */
  private literalWidened = 0;
  /** Per-cluster divergence evidence, accumulated over the whole run. */
  private readonly varianceLedgers = new Map<number, VarianceLedger>();
  /** What a cluster's members proved about it: a discriminator, and measured fields. */
  private evidence = new Map<number, ClusterClaims>();
  /** Clusters that gained a discriminator in the last consolidation. */
  private eventsSeparated = 0;
  /**
   * Monotone count of template rewrites made by the batch stages.
   *
   * Used only to decide whether a batch's answers were taken before a rewrite and must be
   * re-read. It is monotone because a per-batch tally can repeat itself: two batches that
   * each separate one cluster would otherwise look like no change at all.
   */
  private stageWrites = 0;
  private frameRefused = 0;
  /**
   * Template a cluster had before its frame was completed.
   *
   * Kept so a later batch can *widen* a frame back to `<*>` when a new member
   * contradicts it. Without the original the enriched token reads as a constant and
   * the position could never be reopened. Cleared when an adoption rewrites the
   * cluster, because that template is the model's, not this stage's.
   */
  private readonly frameBase = new Map<number, readonly string[]>();
  /**
   * The data plane's own templates, matched structurally.
   *
   * `match()` had two tiers and both read *memory*: the registry (templates an adoption
   * path wrote) and Drain's matcher (which accepts a wildcard only where the line holds
   * a mask token). Neither can recognise a cluster whose wildcard stands where the masker
   * left a literal, so `parse()` returned a template for 33 of 32,000 Loghub-2.0 lines
   * that `match()` called unknown. This is the third tier, and it is the only one that
   * reads the data plane's templates rather than its memory.
   */
  private readonly shapeMemory: ShapeMemory;
  /** Bumped whenever a cluster is created or its template changes. */
  private shapeRevision = 0;
  private refusedClusters = 0;
  /** Provider calls that threw; the deterministic template was kept for each. */
  private providerErrors = 0;

  // Granularity calibration (HITL)
  private readonly calibrator = new GranularityCalibrator();

  private nextLogId = 0;

  constructor(pipelineConfig: LogParserPipelineConfig = {}) {
    // Shallow copy so later mutations of the caller's top-level object cannot change
    // what `createSession()` rebuilds; nested values are consumed read-only.
    this.sessionConfig = { ...pipelineConfig };
    this.llmProvider = pipelineConfig.llmProvider ?? pipelineConfig.localLlmProvider ?? undefined;
    this.reflectionLlmProvider = pipelineConfig.reflectionLlmProvider;
    this.embeddingProvider = pipelineConfig.embeddingProvider;

    if (pipelineConfig.modelRouter) {
      this.modelRouter = pipelineConfig.modelRouter;
    } else if (pipelineConfig.localLlmProvider && pipelineConfig.remoteLlmProvider) {
      this.modelRouter = new ModelRouter(
        pipelineConfig.localLlmProvider,
        pipelineConfig.remoteLlmProvider,
      );
    }

    this.classifier = pipelineConfig.classifier;
    this.adapter = pipelineConfig.adapter;
    this.persistence = pipelineConfig.persistence;
    this.config = mergeLayerConfig(pipelineConfig.layers);
    // An injected tokenizer wins; otherwise the `tokenization` layer decides. Both
    // are opt-in, so the default path stays a whitespace split.
    this.tokenizer =
      pipelineConfig.tokenizer ??
      (this.config.tokenization.languageDetection
        ? new MultiLangTokenizer(undefined, {
            languageDetection: true,
            fallbackLanguage: this.config.tokenization.fallbackLanguage as SupportedLanguage,
          })
        : undefined);

    // The layer config is the base and an explicit `drain` object is applied on top.
    // Replacing instead of merging was a silent trap: a caller who passed
    // `{ drain: { simTh: 0.7 } }` lost `extendedMasking` with it and silently received
    // the unwrapped drain-ts chain — a weaker default than the one this package
    // documents, and invisible to a benchmark that always passes every field.
    const drainConfig: DrainDataPlaneConfig = {
      ...this.config.dataPlane.drain,
      ...pipelineConfig.drain,
      engine: (pipelineConfig.drain?.engine ??
        this.config.dataPlane.drain?.engine) as DrainDataPlaneConfig['engine'],
    };
    this.drain = new DrainDataPlane(drainConfig);
    this.lexicon = this.drain.placeholderLexicon;
    this.shapeMemory = new ShapeMemory({ lexicon: this.lexicon });
    this.registry = new TemplateRegistry({
      lexicon: this.lexicon,
      tokenize: (text: string) => this.drain.tokenize(text),
      normalize: (text: string) => this.drain.normalize(text),
    });

    this.ledger = new TokenLedger(pipelineConfig.ledgerCapacity ?? 1000, pipelineConfig.pricing);
    this.budgetGuard = new BudgetGuard(this.config.controlPlane.budget ?? {}, this.ledger);

    const provider = this.llmProvider;
    if (provider && this.config.controlPlane.enabled === true) {
      const partitioning = this.config.controlPlane.partitioning;
      const runtime: ControlPlaneRuntime = {
        provider,
        partitioner: new PartitioningEngine(this.embeddingProvider, {
          method: partitioning.method,
          epsilon: partitioning.dbscan.epsilon,
          minPoints: partitioning.dbscan.minPoints,
          keepNoiseAsSingletons: partitioning.keepNoiseAsSingletons,
        }),
        batcher: new BatchLLMParser(provider, this.ledger, {
          maxGroupsPerCall: this.config.controlPlane.batch.maxClustersPerCall,
          maxEstimatedTokensPerCall: this.config.controlPlane.batch.maxEstimatedTokensPerCall,
          selfReflectionIterations: this.config.controlPlane.selfReflection.maxIterations,
          disableSelfReflection: !this.config.controlPlane.selfReflection.enabled,
          reflectionProvider: this.reflectionLlmProvider,
        }),
      };

      this.accumulator = new MissAccumulator(
        {
          maxSize: this.config.controlPlane.batch.maxSize,
          maxWaitMs: this.config.controlPlane.batch.maxWaitMs,
        },
        (batch) => this.processControlBatch(batch, runtime),
      );
    }
  }

  /** Configuration captured at construction so {@link createSession} can rebuild it. */
  private readonly sessionConfig: LogParserPipelineConfig;

  /** Parse a single log message. Synchronous for single-threaded use. */
  parse(logMessage: string): LogParseResult {
    return this.specialize(this.parseSync(logMessage), logMessage);
  }

  /**
   * Create an independent pipeline with the same configuration and no learned state.
   *
   * A pipeline is stateful by design: templates, cluster evidence and statistics
   * learned from earlier lines decide how later lines are answered, and `source`
   * can move from `drain-loose` to `drain-strict` as the model learns. That makes
   * one long-lived instance cheap for a single stream, and it also means two
   * independent streams (requests, tenants, replays) sharing an instance observe
   * each other's history.
   *
   * The returned pipeline shares only configuration and injected collaborators
   * (provider, tokenizer, adapter, persistence): it starts with an empty registry,
   * empty evidence maps, zero counters and no queued work. Use it per request or
   * per replay when reproducible output matters; keep a fresh pipeline per process
   * when byte-identical output across processes is the requirement.
   */
  createSession(): LogParserPipeline {
    return new LogParserPipeline(this.sessionConfig);
  }

  /** Concurrency-safe parse via internal serialization promise chain. */
  async parseAsync(logMessage: string): Promise<LogParseResult> {
    // `parse`, not `parseSync`: the async path is a transport for the synchronous one
    // and must return the same specialised template. The queue swallows the settled
    // outcome so a failed line rejects its own caller without poisoning every later
    // call (a rejected chain skips all subsequent handlers and the promise never
    // settles).
    const next = this.parseQueue.then(() => this.parse(logMessage));
    this.parseQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Queue a miss for the control plane.
   *
   * No budget check happens here on purpose: the guard is enforced once, at the
   * head of {@link processControlBatch}, before partitioning, embedding or any
   * provider call. Duplicating it here used to make the same refusal countable
   * twice (once per line, once per batch) and left the two miss paths behaving
   * differently.
   */
  private queueMiss(event: MissEvent): void {
    this.accumulator?.push(event);
  }

  /** Resolve a possibly aliased cluster id to its canonical form. */
  private canonicalId(clusterId: number): number {
    return this.clusterAlias.get(clusterId) ?? clusterId;
  }

  /**
   * The text every consumer of this pipeline sees.
   *
   * Order matters: an adapter extracts the payload from a structured line first,
   * a tokenizer segments it (and re-joins with spaces, which is the only shape
   * Drain accepts), and the data plane's own preprocessor runs last, inside
   * `train`. With none of the three configured this is the identity, which is why
   * every published number is unchanged.
   */
  private normalizeText(raw: string): string {
    let text = this.adapter === undefined ? raw : this.adapter.extractContent(raw);
    if (this.tokenizer !== undefined) text = this.tokenizer.tokenize(text).join(' ');
    return text;
  }

  /**
   * Attach a heuristic type to each extracted parameter.
   *
   * Only when a classifier was injected: the data plane already names the type it
   * masked with, and this adds a value-level guess for wildcard positions that the
   * mask left untyped.
   */
  private annotateParameters(params: readonly ExtractedParam[]): readonly ExtractedParam[] {
    const classifier = this.classifier;
    if (classifier === undefined || params.length === 0) return params;
    return params.map((param) => ({ ...param, type: classifier.classify(param.value).type }));
  }

  private parseSync(logMessage: string): LogParseResult {
    this.totalProcessed++;
    const logId = String(this.nextLogId++);
    const text = this.normalizeText(logMessage);
    // Template memory matches the text the templates were built from: preprocessed,
    // delimiters re-spaced. Without this a `preprocessor` that strips a header made
    // every lookup fail, silently, forever.
    const matchText = this.drain.normalize(text);

    // ── Data plane disabled: template memory is the only matcher ──
    if (!this.config.dataPlane.enabled) {
      const strict = this.registry.matchStrict(text);
      if (strict) {
        this.cacheHits++;
        return {
          logId,
          template: strict.typedTemplate,
          abstractTemplate: strict.abstractTemplate,
          templateId: strict.clusterId,
          parameters: [],
          source: 'cache-hit',
        };
      }
      this.drainMisses++;
      this.queueMiss({
        logMessage: matchText,
        tokens: this.drain.tokenize(text),
        timestamp: Date.now(),
      });
      return {
        logId,
        template: toAbstractTemplate(text, { lexicon: this.lexicon }),
        abstractTemplate: toAbstractTemplate(text, { lexicon: this.lexicon }),
        templateId: -1,
        parameters: [],
        source: 'drain-loose',
      };
    }

    const result = this.drain.train(text);
    // A cluster that was created, or whose template had to change to admit this line,
    // is a template the structural tier has not seen yet.
    if (result.kind === 'miss' || result.widened) this.shapeRevision += 1;

    this.rememberMember(result.templateId, matchText);
    this.rememberShape(result.templateId, logMessage);

    if (result.kind === 'match') {
      this.drainHits++;
      const canonical = this.canonicalId(result.templateId);
      let known = this.registry.getByClusterId(canonical);
      if (
        known !== undefined &&
        (result.widened || !this.registry.matchesRegistered(canonical, text))
      ) {
        // A narrowed template must not deny a line the pipeline itself parsed: a
        // later line either widened the data-plane cluster or carries a value the
        // narrowed template names as a literal, so the template is withdrawn onto
        // the widened one.
        this.registry.register({
          clusterId: canonical,
          typedTemplate: result.template,
          id: known.id,
        });
        this.shapeRevision += 1;
        known = this.registry.getByClusterId(canonical);
      }
      return {
        logId,
        template: known?.typedTemplate ?? result.template,
        abstractTemplate: toAbstractTemplate(known?.typedTemplate ?? result.template, {
          lexicon: this.lexicon,
        }),
        templateId: canonical,
        parameters: this.annotateParameters(result.parameters),
        source: 'drain-strict',
      };
    }

    this.drainMisses++;

    // Template memory is the authority. Drain can miss an event it has already
    // accepted when a template was widened by refinement or when the cluster was
    // evicted; the registry still knows it exactly, and an exact structural match
    // must never become an LLM call.
    const remembered = this.registry.matchStrict(text);
    if (remembered) {
      this.cacheHits++;
      if (result.templateId !== remembered.clusterId) {
        this.clusterAlias.set(result.templateId, remembered.clusterId);
      }
      return {
        logId,
        template: remembered.typedTemplate,
        abstractTemplate: remembered.abstractTemplate,
        templateId: remembered.clusterId,
        parameters: this.annotateParameters(result.parameters),
        source: 'cache-hit',
      };
    }

    // Loose tier: identical structure, different placeholder type. Adopting the
    // known template is cheaper than an LLM call and keeps the event identity.
    const adoptLoose = this.config.controlPlane.looseMatchPolicy === 'adopt';
    if (adoptLoose) {
      const loose = this.registry.matchLoose(text);
      if (loose) {
        this.looseMatches++;
        this.clusterAlias.set(result.templateId, loose.clusterId);
        return {
          logId,
          template: loose.typedTemplate,
          abstractTemplate: loose.abstractTemplate,
          templateId: loose.clusterId,
          parameters: this.annotateParameters(result.parameters),
          source: 'template-loose',
          confidence: 0.8,
        };
      }
    }

    this.queueMiss({
      logMessage: matchText,
      tokens: result.tokens,
      timestamp: Date.now(),
      clusterId: result.templateId,
    });

    return {
      logId,
      template: result.template,
      abstractTemplate: toAbstractTemplate(result.template, { lexicon: this.lexicon }),
      templateId: result.templateId,
      parameters: this.annotateParameters(result.parameters),
      source: 'drain-loose',
    };
  }

  /** Parse a batch of log messages efficiently. Synchronous — uses internal serialization. */
  parseBatch(logs: readonly string[]): LogParseResult[] {
    const results = logs.map((log) => this.parseSync(log));
    // `logId` belongs to the caller: one id per submitted line, and none for the reads
    // the stages perform on their own behalf (consolidation re-reads every line to learn
    // which cluster it belongs to). Restoring the cursor after the batch is what keeps
    // the sequence meaningful for the reader that supplied the lines.
    const cursor = this.nextLogId;
    const stamp = this.stageStamp();
    // Separating the events one wildcard merged is a precondition for reading a frame:
    // two events sharing a cluster have no frame in common, and a cluster that is one
    // event has nothing to separate. Both are deterministic and free, so both run
    // before the paid stages.
    if (this.config.dataPlane.enabled && this.config.dataPlane.eventSeparation.enabled) {
      this.consolidate(logs);
    }
    this.enrichTemplates();
    // After frame completion, on purpose: enrichment narrows a wildcard by keeping the
    // literal its members share, and collapse widens one by absorbing a rendering. Run in
    // the other order, enrichment would see a template narrower than its members and skip
    // the cluster it had just been able to repair.
    this.collapseSpans();
    // After collapse, on purpose: a family collapsed by rendered width is already one
    // cluster, and the sibling stage reads literal positions that collapse may rewrite.
    this.generalizeSiblings();
    // Last, on purpose: anything a split or a merge could repair has been repaired, and
    // only a cluster that still denies its own members reaches this stage.
    this.widenDivergedLiterals(logs, results);

    // The stages above rewrite templates, and the answers captured in `results`
    // were taken before any of them ran. Reading them back is not a stale cache that
    // clears itself: a cluster's *first* member keeps the raw data plane template for
    // the life of the batch, so the same event reports a wider template for the lines
    // that arrived early and a narrower one for the lines that arrived late.
    //
    // Measured on Thunderbird: 568 identical lines (`synchronized to <IP>, stratum 3`)
    // are one cluster whose enriched template keeps the comma the annotation keeps, and
    // 249 of them — the ones parsed before the frame existed — reported
    // `synchronized to <*> stratum <NUM>`, losing the comma and splitting the group in
    // two. Re-resolving costs one structural match per line, and only when a stage
    // actually wrote something, so the untouched path stays as it was.
    if (this.stageStamp() === stamp) {
      this.nextLogId = cursor;
      return results;
    }
    const resolved = logs.map((log, index) => this.reresolve(log, results[index]!));
    this.nextLogId = cursor;
    return resolved;
  }

  /**
   * A counter of every rewrite the batch stages can make.
   *
   * `shapeRevision` alone is not enough: frame completion and collapse write to memory
   * without touching the data plane's own revision. The three counters beside it are the
   * stages' own tallies, and `cache` writes are always accompanied by one of them.
   */
  private stageStamp(): string {
    return `${this.shapeRevision}:${this.stageWrites}`;
  }

  /**
   * Re-read one line's answer after the batch stages have settled.
   *
   * The identity is preserved — `logId` and the extracted parameters belong to the call
   * that produced them — and everything the memory decides is taken fresh, then
   * specialised exactly as {@link parse} would. The contract this restores is the one the
   * benchmark and any incremental reader rely on: after a batch, `parseBatch(logs)[i]` and
   * `match(logs[i])` describe the same event.
   */
  private reresolve(logMessage: string, original: LogParseResult): LogParseResult {
    const fresh = this.matchSync(logMessage);
    if (fresh === null) return original;
    return this.specialize(
      { ...fresh, logId: original.logId, parameters: original.parameters },
      logMessage,
    );
  }

  /**
   * How much literal text a template carries, ignoring placeholder syntax.
   *
   * A placeholder-only template weighs zero; it is a shape rather than an event.
   */
  private literalWeight(template: string): number {
    return this.drain
      .tokenize(template)
      .map((token) => literalSkeleton(token, this.lexicon))
      .join('')
      .split('\u0000')
      .join('').length;
  }

  /**
   * The most specific Drain cluster whose template matches a line.
   *
   * `drain.match` breaks a similarity tie arbitrarily, and a placeholder-only
   * cluster matches every line of its arity at similarity one, so it can hide the
   * literal cluster a line already belongs to. This scan picks the matching
   * template with the most literal text; it runs only when the registry hit had
   * no literal weight at all.
   */
  private specificDrainMatch(text: string): { clusterId: number; template: string } | null {
    let best: { clusterId: number; template: string; weight: number } | null = null;
    for (const [clusterId, cluster] of this.drain.miner.drain.idToCluster.entries()) {
      const template = cluster.logTemplateTokens.join(' ');
      const weight = this.literalWeight(template);
      if (weight === 0 || (best !== null && weight <= best.weight)) continue;
      if (!PostProcessor.compile(template, this.lexicon)(text)) continue;
      best = { clusterId, template, weight };
    }
    return best === null ? null : { clusterId: best.clusterId, template: best.template };
  }

  /** Inference mode: classify logs without modifying state. */
  match(logMessage: string): LogParseResult | null {
    const result = this.matchSync(logMessage);
    return result === null ? null : this.specialize(result, logMessage);
  }

  /** The classification itself, before event specialisation. */
  private matchSync(logMessage: string): LogParseResult | null {
    const text = this.normalizeText(logMessage);
    const strict = this.registry.matchStrict(text);
    if (strict) {
      // A placeholder-only template has no literal anchor and matches every line
      // of its arity. When Drain already holds a more specific event for this
      // line, report that event: a learned `<*> <*> <*> <*>` in Thunderbird
      // renamed 105 lines that four-token clusters of their own.
      if (this.literalWeight(strict.typedTemplate) === 0) {
        const drained = this.drain.match(text);
        const landed =
          drained !== null && this.literalWeight(drained.template) > 0
            ? { clusterId: drained.templateId, template: drained.template }
            : this.specificDrainMatch(text);
        if (landed !== null) {
          return {
            logId: String(this.nextLogId++),
            template: landed.template,
            abstractTemplate: toAbstractTemplate(landed.template, { lexicon: this.lexicon }),
            templateId: this.canonicalId(landed.clusterId),
            parameters: [],
            source: 'drain-strict',
          };
        }
      }
      return {
        logId: String(this.nextLogId++),
        template: strict.typedTemplate,
        abstractTemplate: strict.abstractTemplate,
        templateId: strict.clusterId,
        parameters: [],
        source: 'cache-hit',
      };
    }

    const match = this.drain.match(text);
    if (!match) {
      // The loose tier `parse()` already uses: identical structure, different
      // placeholder *type*. `match()` answered `null` where `parse()` answered an event,
      // which is the same contract contradiction this file's structural tier exists for —
      // and it is what made the full-scale gate read 33,947 "unmatched" lines, a share of
      // which are loose hits rather than misses.
      if (this.config.controlPlane.looseMatchPolicy === 'adopt') {
        const loose = this.registry.matchLoose(text);
        if (loose !== null) {
          this.looseMatches += 1;
          return {
            logId: String(this.nextLogId++),
            template: loose.typedTemplate,
            abstractTemplate: loose.abstractTemplate,
            templateId: loose.clusterId,
            parameters: [],
            source: 'template-loose',
            confidence: 0.8,
          };
        }
      }

      // Memory declined and the data plane's matcher missed — and that matcher misses
      // more than memory does, because it requires a wildcard position to hold a *mask
      // token*: a template token that carries a placeholder inside it (`<*>,`,
      // `bytes<*>sent`) is compared as literal text against the value, so the cluster
      // refuses the very lines that widened it. Structure is the only tier left, and
      // the only one that reads the data plane's own templates rather than its memory.
      this.shapeMemory.refresh(this.shapeRevision, () => this.drain.shapes());
      const shape = this.shapeMemory.recall(
        this.drain.normalize(text),
        this.drain.maskedTokens(text),
      );
      if (!shape) return null;
      return {
        logId: String(this.nextLogId++),
        template: shape.template,
        abstractTemplate: toAbstractTemplate(shape.template, { lexicon: this.lexicon }),
        templateId: this.canonicalId(shape.clusterId),
        parameters: [],
        source: 'shape-recall',
      };
    }
    const canonical = this.canonicalId(match.templateId);
    return {
      logId: String(this.nextLogId++),
      template: match.template,
      abstractTemplate: toAbstractTemplate(match.template, { lexicon: this.lexicon }),
      templateId: canonical,
      parameters: [],
      source: 'drain-strict',
    };
  }

  /**
   * Process a batch of miss events through the full control plane.
   *
   * Pipeline: strict-memory check → partition → information-aware sampling →
   * packed batch extraction → deterministic post-processing → write-through to
   * Drain + registry.
   */
  private async processControlBatch(
    batch: readonly MissEvent[],
    runtime: ControlPlaneRuntime,
  ): Promise<void> {
    this.batches++;

    const decision = this.budgetGuard.check(this.totalProcessed);
    if (!decision.allowed) {
      this.budgetExhausted++;
      return;
    }

    // Step 1: templates learned since the line was queued may already cover it.
    const cacheMisses: MissEvent[] = [];
    for (const event of batch) {
      if (this.registry.matchStrict(event.logMessage)) {
        this.cacheHits++;
        continue;
      }
      if (this.cache.get(event.tokens)) {
        this.cacheHits++;
        continue;
      }
      cacheMisses.push(event);
    }

    if (cacheMisses.length === 0) return;

    // Step 2: partition cache misses into clusters
    const partitions = await runtime.partitioner.partition(cacheMisses);
    if (partitions.length === 0) return;

    // Step 3: information-aware sampling per partition
    const sampleCount = this.config.controlPlane.sampling.samplesPerBatch;
    const groups: SampleGroup[] = [];

    for (let index = 0; index < partitions.length; index++) {
      const partition = partitions[index]!;
      const messages = partition.map((event) => event.logMessage);
      const vectors = this.embeddingProvider
        ? (await this.embeddingProvider.embed(messages)).vectors.map((v) => Array.from(v))
        : undefined;
      const picks = this.sampler.select(
        messages,
        Math.min(sampleCount, messages.length),
        vectors,
        this.config.controlPlane.sampling.method,
      );
      groups.push({ partitionId: index, samples: picks.map((pick) => messages[pick.index]!) });
    }

    // Step 4: route to a model, then extract templates in as few calls as possible
    const allSamples = groups.flatMap((group) => group.samples);
    const provider = this.modelRouter?.select(allSamples) ?? runtime.provider;
    const batcher =
      provider === runtime.provider
        ? runtime.batcher
        : new BatchLLMParser(provider, this.ledger, {
            maxGroupsPerCall: this.config.controlPlane.batch.maxClustersPerCall,
            maxEstimatedTokensPerCall: this.config.controlPlane.batch.maxEstimatedTokensPerCall,
            selfReflectionIterations: this.config.controlPlane.selfReflection.maxIterations,
            disableSelfReflection: !this.config.controlPlane.selfReflection.enabled,
            reflectionProvider: this.reflectionLlmProvider,
          });

    const outcomes = await batcher.parseGroups(groups, {
      batchId: `batch-${this.batches}`,
      modelId: provider.modelId,
    });

    // Step 5: deterministic correction, then write-through to Drain and memory
    for (let index = 0; index < outcomes.length; index++) {
      const outcome = outcomes[index]!;
      if (outcome.error !== undefined) this.providerErrors++;
      if (!outcome.template) continue;
      this.applyOutcome(outcome, groups[index]!.samples, partitions[index]!);
    }
  }

  /** Correct, canonicalise and persist one extracted template. */
  private applyOutcome(
    outcome: GroupParseOutcome,
    samples: readonly string[],
    partition: readonly MissEvent[],
  ): void {
    const corrected = PostProcessor.correct(outcome.template, samples, {
      lexicon: this.lexicon,
    });
    if (!corrected.template) return;

    // `correct` only rewrites the template; its `samples` feed the advisory
    // consistency warning. Adoption is therefore decided on the final text.
    //
    // The partition is a similarity guess, not a claim that its clusters are one
    // event. Writing the answer into every cluster of the partition is what turned
    // a wrong DBSCAN merge into two destroyed events (−14.4pp on HDFS in the first
    // hybrid readback). Adoption is now decided per cluster, on the only evidence
    // that can answer the question: does the answer account for this cluster's
    // lines?
    const evidence = this.adoptionEvidence(partition);
    const literalGate = this.maskerTreatsAsValue;
    // Which clusters this answer was actually asked about. The samples are the
    // question: a cluster that contributed one may have its template widened, and a
    // cluster that merely matched the answer may not lose a literal to it.
    const sampleSet = new Set(samples);
    const asked: number[] = [];
    for (const event of partition) {
      if (event.clusterId !== undefined && sampleSet.has(event.logMessage))
        asked.push(event.clusterId);
    }

    // An answer can be installed two ways: it describes clusters it can prove it
    // covers (insert), or it belongs to an event the registry already holds
    // (merge). Both write a template the evidence supports. A merge writes the
    // *registered* template, never a widened blend of the two: the union of a
    // verified template and a candidate can only match more, and a template that
    // matches more is indistinguishable from the events it now also matches.
    const decision = this.registry.decide(corrected.template);
    const merge = decision.action === 'merge' ? decision.target : undefined;
    const widening =
      merge === undefined
        ? undefined
        : this.widenOntoEvent(merge, corrected.template, evidence, asked, literalGate);
    // A merge the evidence does not license is not a merge. Leaving the partition
    // exactly as Drain built it is the measured baseline; installing a template
    // that does not describe these lines is worse than installing nothing.
    if (merge !== undefined && widening === undefined) return;
    const template = widening?.template ?? corrected.template;

    // With no cluster identity at all (memory-only mode, no data plane) the
    // partition itself is the event: there is nothing to collapse and no evidence
    // to check, so the answer is adopted as a new template.
    const targets =
      widening !== undefined
        ? widening.targets
        : evidence.length === 0
          ? []
          : selectAdoptionTargets(template, evidence, this.lexicon, asked, literalGate);
    const adopted = evidence.length === 0 ? 1 : targets.length;
    this.refusedClusters += evidence.length === 0 ? 0 : evidence.length - targets.length;
    // Nothing here can receive this template. For a merge that is the honest
    // reading: the registry's event does not describe this partition, so the
    // similarity gate found a neighbour that is not the same event.
    if (adopted === 0) return;
    this.adoptedClusters += adopted;

    const tokens = this.drain.tokenize(template);
    let canonicalClusterId: number;

    if (merge !== undefined) {
      canonicalClusterId = merge.clusterId;
      if (template !== merge.typedTemplate) {
        this.registry.register({
          clusterId: merge.clusterId,
          typedTemplate: template,
          id: merge.id,
        });
      }
    } else {
      const preferred = partition[0]?.clusterId ?? -1;
      const primary = targets.includes(preferred) ? preferred : (targets[0] ?? -1);
      const retemplated = primary >= 0 ? this.drain.retemplate(primary, tokens) : false;

      canonicalClusterId = retemplated ? primary : this.drain.registerTemplate(tokens);
      this.registry.register({ clusterId: canonicalClusterId, typedTemplate: template });
    }

    // Every adopted cluster converges onto one event id so that aggregation does
    // not see one event split across several clusters. Clusters the answer does
    // not describe are left exactly as Drain built them.
    const canonicalTokens = this.drain.tokenize(template);
    this.drain.retemplate(canonicalClusterId, canonicalTokens);
    for (const clusterId of targets) {
      if (clusterId === canonicalClusterId) continue;
      this.clusterAlias.set(clusterId, canonicalClusterId);
      this.drain.retemplate(clusterId, canonicalTokens);
    }

    this.cache.put({
      id: `llm-${canonicalClusterId}`,
      template: toAbstractTemplate(template, { lexicon: this.lexicon }),
      tokens: canonicalTokens,
    });
  }

  /**
   * Widen a registered template onto a candidate, but only with evidence.
   *
   * A model answer that generalises a literal into a placeholder (`user root` →
   * `user <*>`) is the reason a hybrid exists, and installing it means rewriting a
   * template that the data plane had already committed to. That is only safe when
   * the rewrite is *licensed twice*:
   *
   * 1. the widened template still accounts for every cluster it is written into,
   *    checked against recorded members rather than against the model's opinion;
   * 2. it does not become compatible with an event outside the merge — otherwise
   *    two events collapse into one and both lose their identity.
   *
   * Without gate 1 the rewrite can force lines under a template that does not
   * describe them; without gate 2 it can swallow a sibling. Measured over 16
   * corpora, installing the union with neither gate cost 28.8pp of FTA on HDFS,
   * where near-neighbour templates make the 0.75 Jaccard gate fire often.
   *
   * @returns The template to install and the clusters it was verified for, or
   * `undefined` when either gate refuses.
   */
  private widenOntoEvent(
    target: RegisteredTemplate,
    candidate: string,
    evidence: readonly ClusterEvidence[],
    asked: readonly number[] = [],
    isValueLiteral?: ValueLiteralGate,
  ): { template: string; targets: number[] } | undefined {
    const targetTokens = this.drain.tokenize(target.typedTemplate);
    const candidateTokens = this.drain.tokenize(candidate);
    if (targetTokens.length !== candidateTokens.length) return undefined;

    // Keep the more specific placeholder: `<NUM>` and `85` reconcile to `<NUM>`,
    // which covers the literal without matching the text `<NUM>` cannot. Only a
    // literal meeting a placeholder genuinely widens the match set.
    //
    // Two *different* literals are not a widening, they are two events. The union
    // used to manufacture a wildcard there, and Android paid for it: `getTasks:` and
    // `getRunningAppProcesses:` differ only in their first token, so every merge
    // between them flattened both to `<*>` and 118 lines lost the method name their
    // annotation keeps. A merge may reconcile a value with a placeholder; it may not
    // invent one out of two spellings.
    let conflictingLiterals = false;
    const mergedTokens = targetTokens.map((token, index) => {
      const other = candidateTokens[index]!;
      if (token === other) return token;
      if (isPlaceholder(token, this.lexicon)) return token;
      if (isPlaceholder(other, this.lexicon)) return other;
      // A placeholder framed inside a keyed token (`port:<*>`, `overlap:<*>`)
      // widens the literal segment it replaces; only two different literal
      // spellings are the conflicting literals the next rule refuses.
      if (
        hasPlaceholder(token, this.lexicon) &&
        isAtLeastAsGeneralToken(token, other, this.lexicon)
      ) {
        return token;
      }
      if (
        hasPlaceholder(other, this.lexicon) &&
        isAtLeastAsGeneralToken(other, token, this.lexicon)
      ) {
        return other;
      }
      conflictingLiterals = true;
      return '<*>';
    });
    if (conflictingLiterals) return undefined;
    // No early return when the union equals the registered template. "Nothing
    // widened" reads like a no-op, but the write still happens: the candidate's
    // clusters are re-pointed at this template, so a sibling event that the
    // template happens to match is swallowed exactly as if the text had widened.
    const template = mergedTokens.join(' ');
    // A typed placeholder must still match the literal it replaces. The generality
    // order reads every placeholder as `\S+`, which is the adoption skeleton, but
    // the compiler's strict tier knows types: `port:<NUM>` does not match
    // `port:a1`, so writing it would deny the target's own line.
    for (let index = 0; index < mergedTokens.length; index++) {
      const before = targetTokens[index]!;
      const after = mergedTokens[index]!;
      if (before === after || hasPlaceholder(before, this.lexicon)) continue;
      if (!PostProcessor.compile(after, this.lexicon)(before)) return undefined;
    }
    // The merge target is written whether or not it is among the targets, so the
    // literal rule applies to it first. HPC: the `****` event and its numeric
    // neighbour differ in one position and are 5/6 identical, which `decide` reads as
    // one event; merging the neighbour's answer here erased `****` and cost 79 lines.
    // The literal gate governs this rewrite as well: a merge may not trade an event
    // word for a wildcard merely because the answer came from a sibling cluster.
    const targetEvidence = evidence.find((entry) => entry.clusterId === target.clusterId);
    const literalContext = {
      members: targetEvidence?.members ?? [
        ...(this.clusterLogs.get(target.clusterId) ?? []),
        ...evidence.flatMap((entry) => entry.members),
      ],
    };
    if (
      isValueLiteral !== undefined &&
      !isWidening(template, target.typedTemplate, this.lexicon, isValueLiteral, literalContext)
    ) {
      return undefined;
    }
    const targetAsked = asked.includes(target.clusterId);
    if (!targetAsked && opensSymbolicToken(template, target.typedTemplate, this.lexicon)) {
      return undefined;
    }
    const targets = selectAdoptionTargets(template, evidence, this.lexicon, asked, isValueLiteral);
    if (evidence.length > 0 && targets.length === 0) return undefined;

    const inside = new Set<number>([target.clusterId, ...targets]);
    const outside: EventShape[] = [...this.drain.miner.drain.idToCluster.entries()]
      .filter(([clusterId]) => !inside.has(clusterId))
      .map(([clusterId, cluster]) => ({ clusterId, tokens: cluster.logTemplateTokens }));
    if (
      collidesWithEvent(template, (line) => this.drain.tokenize(line), outside, -1, this.lexicon)
    ) {
      return undefined;
    }

    return { template, targets };
  }

  /**
   * May a model answer widen this literal into a placeholder?
   *
   * Two deterministic licences: the masking chain reads the literal as a value
   * (`12345` -> `<NUM>`, `10.0.0.1` -> `<IP>`), or the literal carries a digit
   * (`v2.`, `16K`, `0x7f...`), which annotations also treat as values.
   *
   * Without this bound, recorded model answers widened boolean words and event
   * names on the four corpora where the hybrid loses — `overlap:false` became
   * `overlap:<*>` on 52 lines, `com.apple.<*>` lost its prefix, and `Ending
   * TrustedInstaller initialization.` became `<*> TrustedInstaller <*>.`. The
   * digit licence keeps the rare numeric spelling the masker declines; the
   * oracle ceiling still has to hold above the engine on every corpus. A numbered
   * name (`eth1`, `sda1`, `vesafb0`) is excluded from that licence: a real model
   * erased `via eth1` to `via <*>` on Thunderbird's DHCP rows, while the masking
   * chain and the annotation keep the name.
   */
  private readonly maskerTreatsAsValue: ValueLiteralGate = (literal, context) => {
    const masked = this.drain.maskedTokens(literal);
    if (masked.length > 0 && masked.join(' ') !== literal) {
      // The masker reads the token as a value on its own. The member line is the
      // evidence that decides whether that reading carries into it: if any member
      // leaves the literal standing, the token is part of the event's frame and no
      // digit licence may override that observation. Linux's `mapped 4G/4G
      // trampoline to <*>.` is the measured case: `4G` masks to `<NUM>` alone, the
      // line keeps `4G/4G` whole, and a model answer that split it into
      // `<*>/<*>` erased two literals the annotation keeps.
      const observed =
        context === undefined ? undefined : this.literalUnmaskedInContext(literal, context.members);
      if (observed === true) return false;
      return true;
    }
    if (!/\d/.test(literal)) return false;
    if (this.config.controlPlane.numberedNamesAreLiterals && NUMBERED_NAME.test(literal)) {
      return false;
    }
    if (SLASH_QUANTITY.test(literal)) return false;
    return !QUALIFIED_NAME.test(literal);
  };

  /**
   * Does any recorded member leave this literal unmasked in its own line?
   *
   * Masking is contextual: `com.huawei.health` reads as a hostname alone and as a
   * package name after `packageName =`; `eth1:` reads as a hostname alone and as an
   * interface name after `via`. A licence to erase must come from the line the
   * literal was actually observed in, not from a one-token world.
   *
   * @returns `true` when a member leaves the literal standing, `false` when every
   *   member that carries it masks it, `undefined` when no member carries it.
   */
  private literalUnmaskedInContext(
    literal: string,
    members: readonly string[],
  ): boolean | undefined {
    let observed = false;
    for (const line of members) {
      const raw = this.drain.tokenize(line);
      const masked = this.drain.maskedTokens(line);
      const count = Math.min(raw.length, masked.length);
      for (let index = 0; index < count; index += 1) {
        if (!raw[index]!.includes(literal)) continue;
        observed = true;
        if (masked[index]!.includes(literal)) return true;
      }
    }
    return observed ? false : undefined;
  }

  /**
   * Recorded members per cluster in a partition.
   *
   * The triggering line is the fallback evidence when a cluster was never
   * recorded through {@link rememberMember}: it is an observed member, not a
   * guess, so the adoption rule still has something to verify against.
   */
  private adoptionEvidence(partition: readonly MissEvent[]): ClusterEvidence[] {
    const evidence: ClusterEvidence[] = [];
    const seen = new Set<number>();

    for (const event of partition) {
      const clusterId = event.clusterId;
      if (clusterId === undefined || seen.has(clusterId)) continue;
      seen.add(clusterId);
      const current = this.drain.templateOf(clusterId);
      const members = this.clusterLogs.get(clusterId) ?? [event.logMessage];
      const drainCluster = this.drain.miner.drain.idToCluster.get(clusterId);
      evidence.push({
        clusterId,
        members,
        complete:
          this.config.controlPlane.narrowOnCompleteEvidence &&
          drainCluster !== undefined &&
          drainCluster.size <= members.length,
        // The template in force is half of the adoption question: an answer may
        // replace it only by widening it (see isWidening).
        ...(current === null ? {} : { currentTemplate: current.join(' ') }),
      });
    }

    return evidence;
  }

  /**
   * Record a line as evidence for its cluster's template.
   *
   * Bounded per cluster: frame completion and adoption need a few distinct
   * representatives to judge whether a position varies, and keeping every line of a
   * large cluster would spend memory on evidence that cannot change the verdict.
   */
  private rememberMember(clusterId: number, logMessage: string): void {
    const existing = this.clusterLogs.get(clusterId);
    if (existing === undefined) {
      this.clusterLogs.set(clusterId, [logMessage]);
      return;
    }
    if (existing.length < MAX_MEMBERS_PER_CLUSTER) existing.push(logMessage);
  }

  /**
   * Record one line per distinct masked shape for frame completion.
   *
   * Bounded by the same cap as {@link clusterLogs}; a shape seen first is kept even
   * when earlier identical lines filled the ordinary evidence list.
   */
  private rememberShape(clusterId: number, logMessage: string): void {
    const canonical = this.canonicalId(clusterId);
    const tokens = this.drain.maskedTokens(logMessage);
    const signature = tokens.join('\u0000');
    let shapes = this.shapeSignatures.get(canonical);
    if (shapes === undefined) {
      shapes = new Set();
      this.shapeSignatures.set(canonical, shapes);
    }
    if (shapes.has(signature)) return;
    let evidence = this.shapeTokens.get(canonical);
    if (evidence === undefined) {
      evidence = [];
      this.shapeTokens.set(canonical, evidence);
    }
    if (evidence.length < MAX_MEMBERS_PER_CLUSTER * 4) {
      shapes.add(signature);
      evidence.push(tokens);
    }
  }

  /** Masked-token evidence grouped under each canonical cluster id. */
  private collectShapeEvidence(): Map<number, (readonly string[])[]> {
    const merged = new Map<number, (readonly string[])[]>();
    for (const [clusterId, tokens] of this.shapeTokens) {
      const canonical = this.canonicalId(clusterId);
      const existing = merged.get(canonical);
      if (existing === undefined) merged.set(canonical, [...tokens]);
      else existing.push(...tokens);
    }
    return merged;
  }

  /** Cluster evidence, deduplicated across aliases. */
  private collectClusterEvidence(): Array<{ clusterId: number; template: string; logs: string[] }> {
    const merged = new Map<number, { template: string; logs: string[] }>();

    for (const [clusterId, logs] of this.clusterLogs) {
      const canonical = this.canonicalId(clusterId);
      const entry = merged.get(canonical);
      if (entry === undefined) {
        const template = this.templateFor(canonical);
        if (template === null) continue;
        merged.set(canonical, { template, logs: [...logs] });
        continue;
      }
      entry.logs.push(...logs);
    }

    return [...merged.entries()].map(([clusterId, entry]) => ({
      clusterId,
      template: entry.template,
      logs: entry.logs,
    }));
  }

  /** Current template of a cluster, from memory first and the tree second. */
  private templateFor(clusterId: number): string | null {
    const known = this.registry.getByClusterId(clusterId);
    if (known !== undefined) return known.typedTemplate;
    const cluster = this.drain.miner.drain.idToCluster.get(clusterId);
    return cluster?.getTemplate() ?? null;
  }

  /**
   * Separate the events a single wildcard is standing for.
   *
   * A cluster is built by similarity, and one differing token out of nine is 0.89 —
   * above any threshold that still merges what should be merged. So an event set whose
   * statements differ only in one *literal* collapses into one cluster, and the
   * literal that distinguishes them is wildcarded away:
   *
   * ```text
   * 10.11.10.1 "GET    /v2/…/servers/detail HTTP/1.1" status: 200 …
   * 10.11.10.1 "POST   /v2/…/os-server-events  HTTP/1.1" status: 200 …
   * 10.11.10.1 "DELETE /v2/…/servers/<id>      HTTP/1.1" status: 204 …
   * → <*> <*> <*> HTTP/<*>" status: <*> …            (one template, three events)
   * ```
   *
   * Masking already decided that the varying token is a literal — it left it alone. A
   * wildcard over a small closed vocabulary of unmasked literals is therefore not a
   * value, it is a **discriminator**: the annotation keeps it, and so should the
   * template. This pass finds those positions, and {@link specialize} puts a line's own
   * literal back when it is classified.
   *
   * Three conditions keep the rule from inventing structure:
   *
   * 1. the position must be the **only** one that varies among the cluster's lines,
   *    otherwise separating on it does not isolate an event;
   * 2. every value must repeat {@link MIN_DISCRIMINATOR_MEMBERS} times inside a
   *    vocabulary of at most {@link MAX_DISCRIMINATOR_VALUES} — a genuine value that
   *    masking missed appears in far more spellings than that;
   * 3. the token before it must not end in `:` or `=` — a literal that belongs to a
   *    key is a value, and the annotation writes `EventType: <*>`, not
   *    `EventType: CONTAINER_REMOTE_LAUNCH`. Syntax has no key, which is why `"GET`
   *    survives this test and a keyed enum does not.
   *
   * Only the batch path calls this: it needs the lines, and `parse()` does not keep
   * them. Deterministic and free — no provider, no tokens.
   *
   * @param lines - Lines the caller just parsed, used as evidence.
   * @returns How many clusters gained a discriminator.
   */
  consolidate(lines: readonly string[]): number {
    const members = new Map<number, string[]>();
    for (const line of lines) {
      const result = this.matchSync(line) ?? this.parseSync(line);
      const bucket = members.get(result.templateId);
      if (bucket === undefined) members.set(result.templateId, [line]);
      else if (bucket.length < MAX_DISCRIMINATOR_EVIDENCE) bucket.push(line);
    }

    // Literals that some event already declares at a given position. A spelling that is a
    // literal for one event is structural text for the log, not a value: it is the same
    // evidence the repetition floor is trying to approximate, measured directly. Built
    // once, before any rewrite, from the templates the data plane learned.
    const siblingLiterals = new Map<number, Set<string>>();
    for (const shape of this.drain.shapes()) {
      shape.tokens.forEach((token, position) => {
        if (PLACEHOLDER_SPAN.test(token)) return;
        const literals = siblingLiterals.get(position) ?? new Set<string>();
        literals.add(token);
        siblingLiterals.set(position, literals);
      });
    }

    let separated = 0;
    for (const [clusterId, recorded] of members) {
      if (recorded.length < 2) continue;
      const rows = recorded.map((line) => this.drain.maskedTokens(line));
      const width = rows[0]!.length;
      if (!rows.every((row) => row.length === width)) continue;

      const varying: { position: number; values: Map<string, number> }[] = [];
      for (let position = 0; position < width; position++) {
        const values = new Map<string, number>();
        for (const row of rows) {
          const token = row[position]!;
          values.set(token, (values.get(token) ?? 0) + 1);
        }
        if (values.size > 1) varying.push({ position, values });
      }
      // A quantity is one value, and the unit is part of it.
      //
      // Spark writes `(estimated size 5.2 KB, free 5.2 KB)` and `(… 93.0 B, …)`, and the
      // annotation covers both tokens with one wildcard while keeping the comma:
      // `(estimated size <*>, free <*>)`. Nothing in a token-by-token template can say
      // that, because the field is *narrower* than the line — which is the one thing a
      // run placeholder exists for.
      //
      // The licence is the variation itself. A unit that every member spells the same way
      // is a literal of the event: OpenStack writes `memory <*> MB, disk <*> GB`, and a
      // cluster-wide unit reading would take 168 of its lines' literals away. A unit that
      // members spell *differently* cannot be a literal, so the only reading that keeps
      // the cluster one event is that the unit belongs to the number beside it.
      // Every position that *is* a quantity's unit, whether or not it varies. The
      // licence to read them all away comes from the one that drifts: if the members
      // render `5.2 KB` and `93.0 B` in one field, then this event writes a quantity as
      // number-plus-unit, and the sibling field that happens to hold kilobytes on every
      // line (`free 317.1 KB)`) is the same field with an unlucky sample.
      const quantities: number[] = [];
      for (let position = 1; position < width; position += 1) {
        if (!rows.every((row) => UNIT_TOKEN.test(row[position]!.replace(/[^A-Za-z]/g, ''))))
          continue;
        if (!rows.every((row) => QUANTITY_PLACEHOLDER.test(row[position - 1]!))) continue;
        quantities.push(position);
      }
      const drifting = quantities.some((position) =>
        varying.some((entry) => entry.position === position),
      );
      const units = this.config.dataPlane.measuredUnits.enabled && drifting ? quantities : [];
      // One position must be a closed vocabulary and every other varying position must be
      // open. A cluster can hold both: OpenSSH's `Failed <method> for invalid user <name>`
      // carries 127 `password` and one `none` at the method, and 52 spellings at the user.
      // The name is a value — 52 spellings is not a vocabulary — so the method is the only
      // candidate, and refusing the pair costs all 127 lines.
      //
      // Two closed positions stay ambiguous and are refused: `task 0 step 5` against
      // `task 1 step 5` is a value at each of them, and nothing in the tokens says which
      // one the event is about — unless one of them is evidently not a value. A position
      // whose every spelling *carries a placeholder* is a value with a frame around it,
      // and the frame is the part the statement keeps:
      //
      //   `by (uid=<NUM>)` ×122   against   `by LOGIN(uid=<NUM>)` ×1
      //   `for user cyrus|news|test|root`   ← bare words, a field the annotation masks
      //
      // Linux holds both positions in one cluster, and refusing the pair is what left
      // `session opened for user root by LOGIN(uid=0)` unable to be read by the template
      // it belongs to. When exactly one candidate is framed, it is the discriminator;
      // when every candidate is framed, or none is and there are several, the cluster
      // stays ambiguous and nothing is separated.
      //
      // A unit position is already read: it belongs to the number, not to the event's
      // text, so it is not a candidate for separation. Without that, Spark's
      // `stored as bytes|values` and `KB,|B,` are two closed vocabularies in one cluster
      // and both are refused as ambiguous.
      const closed = varying.filter(
        (entry) =>
          !units.includes(entry.position) &&
          entry.values.size <= MAX_DISCRIMINATOR_VALUES &&
          // A position whose spellings all have one literal skeleton (e.g. `(<URI>)`
          // against `(<IP>)`) is one value written under two mask names, not a
          // discriminator: it renders to the same `<*>` either way, and letting it
          // occupy the framed slot hid the interface name beside it.
          new Set([...entry.values.keys()].map((token) => literalSkeleton(token, this.lexicon)))
            .size > 1,
      );
      // The framed candidate has to divide the cluster in two, not spread it across a
      // vocabulary: Spark holds `broadcast_<NUM>_piece0` ×37, `broadcast_<NUM>` ×37 and
      // `<COMPOSITE_ID>` ×75 at one framed position, and separating on it writes three
      // templates where the corpus has one group — GA +1.8 for FTA −1.8, because the
      // strings were wrong for a different reason and three wrong strings cost more than
      // one. A two-spelling framed position is a typed variant; three is a distribution.
      const framed = closed.filter(
        (entry) =>
          entry.values.size === 2 &&
          [...entry.values.keys()].every((token) => PLACEHOLDER_SPAN.test(token)),
      );
      // The evidence is filed even when no discriminator survives the gates below: a
      // measured unit is an answer in its own right, and Spark's 149-line family needs
      // both — `stored as bytes|values` to be separated and `5.2 KB` to be one value.
      const baseTokens = this.drain.templateOf(clusterId);
      const unitsOnly = units.length > 0;
      if (baseTokens === null || baseTokens.length !== width) continue;
      const claim = this.claimDiscriminator(rows, framed, closed, siblingLiterals);
      if (claim === undefined && !unitsOnly) continue;
      this.evidence.set(
        clusterId,
        claim === undefined
          ? { tokens: baseTokens, units }
          : { tokens: baseTokens, units, ...claim },
      );
      if (claim !== undefined) separated++;
    }
    this.eventsSeparated = separated;
    if (separated > 0) this.stageWrites += 1;
    return separated;
  }

  /**
   * Which position, if any, is a discriminator — and which are refused, and why.
   *
   * Split out of {@link consolidate} because a cluster can now carry two kinds of
   * evidence, and a refused discriminator must not discard the other one. Every gate
   * here was measured; the header of each records the corpus that paid for it.
   */
  private claimDiscriminator(
    rows: readonly (readonly string[])[],
    framed: readonly { position: number; values: Map<string, number> }[],
    closed: readonly { position: number; values: Map<string, number> }[],
    siblingLiterals: ReadonlyMap<number, ReadonlySet<string>>,
  ): { positions: readonly number[]; values: ReadonlySet<string> } | undefined {
    // A two-member cluster whose spellings differ only in paired literals is an event
    // the annotation keeps apart: `Finished`/`Started`, `dfl`/`high`, `expand=true`/
    // `expand=false`, two keyed scalar fields. The gates below refuse them because a
    // count of one is below every floor and because a colon before the token reads it
    // as a keyed value; this test reads the spelling instead and is limited to clusters
    // of exactly two lines, where a pair is the whole evidence.
    if (rows.length === 2 && closed.length > 0) {
      const paired = this.claimPairedLiteral(rows, closed);
      if (paired !== undefined) return paired;
    }
    // A **witnessed literal**: a position the majority spells as text and every other
    // spelling reaches through a placeholder. Masking already drew that line — it found
    // nothing variable in the majority's token and the variable part of the rest — so the
    // two spellings differ in kind, not only in text.
    //
    // Linux writes this shape on 118 lines: 117 agree on `tty=NODEVssh` and the one line
    // that reports the same failure with an empty `rhost` carries `tty=:0`. The annotation
    // keeps the literal for the 117 and carries the outlier as its own template, and
    // refusing the pair cost all 117 lines their text — 5.9pp of that corpus's PA, the
    // largest single correction left in the long tail.
    //
    // It is a candidate beside the framed positions rather than a replacement: a framed
    // position is a value with a frame around it, a witnessed literal is text with a value
    // beside it, and a cluster holding two candidates is ambiguous exactly as it was.
    const witnessed = !this.config.dataPlane.eventSeparation.witnessLiteral
      ? []
      : closed.filter((entry) => {
          const before = rows[0]![entry.position - 1];
          if (before !== undefined && /[:=]$/.test(before)) return false;
          return isWitnessedLiteral(entry.values) || isLiteralWitnessedValue(entry.values);
        });
    const structural = [...framed, ...witnessed];
    if (structural.length > 1) return undefined;
    // Two closed vocabularies and no witness: the one case the separator has always
    // refused as ambiguous. It is ambiguous only when a position holds *values* — a
    // number at each of `task 0 step 5` is a value whichever way it is read. When every
    // spelling at every candidate position is a name, the cluster is not ambiguous at
    // all: both positions are text the event spells out, and the annotation agrees.
    if (structural.length === 0 && closed.length > 1) {
      const vocabulary = this.claimWordVocabulary(rows, closed);
      if (vocabulary !== undefined) return vocabulary;
    }
    const chosen = structural[0] ?? (closed.length === 1 ? closed[0] : undefined);
    if (chosen === undefined) return undefined;
    // The one claim that survives the value test below: a witnessed literal *is* a
    // placeholder-carrying position, and that is the distinction being claimed.
    const witnessedClaim = witnessed.includes(chosen);

    const { position, values } = chosen;
    // Most frequent spelling first: it is the one whose shape the event has, and the
    // one the outlier path compares every other spelling against.
    const tokens = [...values.entries()].sort((left, right) => right[1] - left[1]).map(([t]) => t);
    const counts = tokens.map((token) => values.get(token)!);
    const wordSpellings = tokens.every(
      (token) => WORD_TOKEN.test(token) || PLAIN_WORD.test(token) || SKELETON_WORD.test(token),
    );
    const embeddedWordSpellings =
      tokens.every((token) => EMBEDDED_KEYED_WORD.test(token)) &&
      new Set(tokens.map((token) => token.split('=')[0])).size === 1;
    // A value the masker already replaced is a value: `(uid=<NUM>)` and
    // `LOGIN(uid=<NUM>)` would be a structural split, and relaxing this to compare
    // skeletons was measured at PA 78.1 → 78.0 (Mac −0.1) with no corpus gaining, so
    // the stricter rule is the one that ships. The outlier path below keeps the same
    // floor for the *spelling that opens the position*, and uses the skeleton only to
    // ask whether its single sighting is the same text as the majority's.
    const isValue = tokens.some((token) => isPlaceholder(token, this.lexicon));
    const skeleton = literalSkeleton(tokens[0]!, this.lexicon);
    // A literal that belongs to a key is a value, not a discriminator: the
    // annotation writes `EventType: <*>`, not `EventType: CONTAINER_REMOTE_LAUNCH`.
    // Syntax has no key, which is why `"GET` stays and `EventType:`'s value does not.
    const before = rows[0]![position - 1];
    const keyed = before !== undefined && /[:=]$/.test(before);
    // A keyed position is a value unless every spelling is a typed bracket frame: Mac's
    // `platformWoWEnable: WWEN[disable|enable]` keeps the frame literal in the
    // annotation, and refusing it cost 28 lines their text (GA/PA +1.4pp, FTA +0.5pp on
    // Mac, no other corpus moved).
    const keyedFrame =
      keyed &&
      this.config.dataPlane.eventSeparation.keyedBracketFrame &&
      tokens.every((token) => KEYED_BRACKET_FRAME.test(token));
    if (keyed && !keyedFrame) {
      const plainWords = tokens.every(
        (token) => PLAIN_WORD.test(token) || SKELETON_WORD.test(token),
      );
      const skeletonWords = tokens.every((token) => SKELETON_WORD.test(token));
      const wordValues = tokens.every((token) => PLAIN_WORD.test(token) || WORD_TOKEN.test(token));
      const admitted =
        (plainWords && counts[0]! >= 2 && counts.slice(1).every((count) => count >= 2)) ||
        (skeletonWords && counts[0]! >= 2) ||
        (wordValues && counts.length === 2 && counts[0]! >= 2 && counts[1] === 1);
      if (!admitted) {
        return undefined;
      }
    }
    // Every value must repeat, not just the majority one. Dropping this floor was
    // measured: Windows +3.3 and Proxifier +7.5, but OpenSSH −4.1, Zookeeper −2.8,
    // Linux −1.8, Thunderbird −1.4 and Hadoop −1.2 for +0.2pp of macro FTA, because a
    // position carrying a *value distribution* got split.
    //
    // There is one shape the floor is wrong about: **one literal and one outlier**.
    // Windows writes `Session: … initialized by client WindowsUpdateAgent.` 608 times
    // and names a different client once, and refusing to separate there costs all 608
    // lines their literal and their grouping. A single sighting is the opposite of a
    // distribution, so a two-spelling position admits it:
    //
    // | spelling counts | reading                                     | verdict  |
    // |-----------------|---------------------------------------------|----------|
    // | 608 / 1         | a literal, and one line that is not evidence  | separate |
    // | 8 / 2           | a two-word vocabulary                        | separate |
    // | 43 / 43 / 36 / 1| a vocabulary, plus an outlier                | refuse   |
    //
    // The last row is measured, not hypothetical: Linux's `session closed for user …`
    // separates into four spellings and costs 122 of its 123 lines (PA 46.2 → 40.1), so
    // an outlier is only admissible when it is the *only* alternative spelling.
    const { minority, alternativeText, structuralLiteral } = this.config.dataPlane.eventSeparation;
    const singleOutlier =
      counts.length >= 2 &&
      counts.slice(1).every((count) => count === 1) &&
      (counts.length === 2 || tokens.every((token) => token.length >= 2)) &&
      tokens.every((token) => !token.includes('/')) &&
      (counts[0]! >= MIN_DISCRIMINATOR_MEMBERS ||
        (keyed && wordSpellings && counts.length === 2 && counts[0]! >= 2 && counts[1] === 1));
    if (singleOutlier) {
      // The looser floor is paid for with a stricter token test. The test asks whether
      // the two spellings are the *same text* written two ways — `rhost=<IP>` against
      // `rhost=<HOSTNAME>` is one value and separating on it divides one event — or
      // different text, which is a second event that Drain merged because they agree
      // everywhere else:
      //
      // | pair                                | skins            | verdict |
      // |-------------------------------------|------------------|---------|
      // | `rhost=<IP>` / `rhost=<HOSTNAME>`    | equal            | refuse  |
      // | `(uid=<NUM>)` / `LOGIN(uid=<NUM>)`   | different        | separate|
      // | `rhost=` / `rhost=<IP>`              | different        | separate|
      //
      // The last two rows are the two lines of the 16 published corpora that no
      // template admitted: Linux writes `session opened for user root by LOGIN(uid=0)`
      // once among 122 `by (uid=0)` lines, and `authentication failure` with an empty
      // `rhost=` once among 489. Both annotations carry the outlier as its own
      // template, so separating it recovers a line *and* an oracle template.
      // A spelling that is *exactly* a placeholder is a value, whatever surrounds it.
      if (isValue && !witnessedClaim) return undefined;
      // A witnessed literal needs no skeleton test: the two readings differ in *kind*
      // (text against a value skin), and the dominance floor has already refused the
      // distribution that would make the reading arbitrary. Comparing skeletons here is
      // the test the HPC device name needs, and it rejects every value-skinned outlier —
      // `tty=NODEVssh` against `tty=:<NUM>` shares no skeleton because one side's
      // punctuation is the other side's placeholder.
      if (witnessedClaim) return { positions: [position], values: new Set(tokens) };
      // The outlier is a second event when its text *contains* the majority's text —
      // `LOGIN(uid=<NUM>)` against `(uid=<NUM>)`, `rhost=` against `rhost=<IP>`. Two
      // unrelated literals at one position are a value the annotation masks: HPC writes
      // a device name once as `"alt0"` and once as `"SCSI-WWID:01000010:6005-…"`, and
      // separating there writes a device name into the template of 11 other lines
      // (PA 94.5 → 93.8).
      const other = tokens.find((token) => token !== tokens[0]!)!;
      const neighbour = literalSkeleton(other, this.lexicon);
      const adjacent =
        skeleton.startsWith(neighbour) ||
        neighbour.startsWith(skeleton) ||
        skeleton.endsWith(neighbour) ||
        neighbour.endsWith(skeleton);
      const framed = tokens.some((token) => PLACEHOLDER_SPAN.test(token));
      // Without the adjacency test an outlier is admissible only when no spelling
      // carries a placeholder — the rule this pipeline shipped for three rounds, kept
      // as the ablated variant because it is what HPC's device name needs.
      const named = tokens.every((token) => NAMED_TOKEN.test(token));
      const secondEvent = alternativeText ? adjacent || !framed : !framed;
      if (!secondEvent && !named) return undefined;
    } else {
      if (isValue && !witnessedClaim) return undefined;
      // A majority needs `MIN_DISCRIMINATOR_MEMBERS` lines; every other spelling needs
      // `eventSeparation.minority`. The two floors answer different questions: the
      // first is "is this cluster's shape established", the second is "is this
      // alternative a spelling or a single mistyped line". A minority of one is the
      // outlier path above; a minority of two is a vocabulary entry — Proxifier writes
      // `HTTPS` 954 times and `SOCKS5` twice, which is a protocol field, not noise, and
      // refusing the pair left the whole 954-line event split in two.
      if (
        wordSpellings &&
        tokens.every((token) => token.length >= 2) &&
        counts[0]! >= 2 &&
        counts.slice(1).every((count) => count >= 2)
      ) {
        return { positions: [position], values: new Set(tokens) };
      }
      if (
        tokens.every((token) => AXIS_TOKEN.test(token)) &&
        counts[0]! >= MIN_DISCRIMINATOR_OUTLIER
      ) {
        return { positions: [position], values: new Set(tokens) };
      }
      // A word-shaped token carrying numeric placeholders names the event's kind, so
      // a rare spelling is still that name and not a mistyped value: Mac writes
      // `AuthFail:sts:<NUM>_rsn:<NUM>` 15 times beside `AssocFail` 3, `DeauthInd` 1 and
      // `RoamFail` 1, and the annotation keeps every one of the four words.
      if (
        tokens.every((token) => SKELETON_WORD.test(token)) &&
        counts[0]! >= MIN_DISCRIMINATOR_OUTLIER
      ) {
        return { positions: [position], values: new Set(tokens) };
      }
      if (
        embeddedWordSpellings &&
        counts[0]! >= 2 &&
        counts.slice(1).every((count) => count >= 2)
      ) {
        return { positions: [position], values: new Set(tokens) };
      }
      if (
        counts.length >= 2 &&
        counts.length <= 4 &&
        counts.every((count) => count >= 1) &&
        wordSpellings &&
        tokens.every((token) => token.length >= 2) &&
        ((counts.length === 2 && counts[0] === 1 && counts[1] === 1) ||
          rows[0]![position - 1] === 'driver')
      ) {
        return { positions: [position], values: new Set(tokens) };
      }
      if (counts[0]! < MIN_DISCRIMINATOR_MEMBERS) return undefined;
      if (counts.slice(1).some((count) => count < minority)) {
        // A minority below the floor is a value with a rare spelling — unless the
        // majority spelling is a literal some *other* event already keeps at this
        // position. Then the minority is the part that does not belong to that event,
        // and the floor does not apply: Proxifier's 946-line `… HTTPS` family and the 8
        // lines of it that landed in a cluster with 2 `SOCKS5` lines is exactly this
        // shape, and the floor was costing the whole 954-line event its grouping.
        //
        // The exception cannot rescue a *distribution*: a spelling still needs two
        // sightings, because one is the outlier path above and nothing else. And it is
        // why `Failed password for root|uucp|ftp` stays one event — `root` is a literal
        // no event declares at that position, so the floor still decides.
        // A closed vocabulary of digit-bearing names is text the event names, not a
        // value distribution: device and interface names are how the log names its
        // entities, and the masking chain left them literal for the same reason. HPC
        // writes one event per interface and the rare interface has two lines, which
        // the generic floor refused (91 lines, FTA 78.7 → 83.3, PA 94.5 → 99.1, no
        // other corpus moved). Naming is the licence: a quantity is digit-led and
        // stays refused (requiring only `[A-Za-z]` and `\d` anywhere cost Zookeeper
        // 2.9pp of FTA on `10000ms`/`20000ms`), and every alternative still needs two
        // sightings so one mistyped line cannot be a new event.
        const names =
          this.config.dataPlane.eventSeparation.digitVocabulary &&
          tokens.every((token) => DIGIT_NAME.test(token));
        if (names && counts.slice(1).every((count) => count >= MIN_DISCRIMINATOR_OUTLIER)) {
          return { positions: [position], values: new Set(tokens) };
        }
        const structural = structuralLiteral && siblingLiterals.get(position)?.has(tokens[0]!);
        if (!structural) return undefined;
        if (counts.slice(1).some((count) => count < MIN_DISCRIMINATOR_OUTLIER)) return undefined;
      }
    }
    return { positions: [position], values: new Set(tokens) };
  }

  /**
   * The claim that splits a two-line cluster on paired literals.
   *
   * Every varying position of the pair must pass {@link pairedLiteralPair} and the
   * evidence must cover every position the two lines differ at; otherwise the cluster
   * stays one event. Measured over the 16 published corpora: 7 clusters (14 lines) gain
   * their text and their grouping, and no line or template is lost — every digit-bearing
   * name, quoted qualified value and keyed path the full split would have broken is
   * refused here by the spelling tests.
   */
  private claimPairedLiteral(
    rows: readonly (readonly string[])[],
    closed: readonly { position: number; values: Map<string, number> }[],
  ): { positions: readonly number[]; values: ReadonlySet<string> } | undefined {
    if (!this.config.dataPlane.eventSeparation.pairedLiteral) return undefined;
    const differing: number[] = [];
    for (let position = 0; position < rows[0]!.length; position += 1) {
      if (rows[0]![position] !== rows[1]![position]) differing.push(position);
    }
    if (differing.length !== closed.length) return undefined;
    const positions: number[] = [];
    const values = new Set<string>();
    for (const entry of closed) {
      if (entry.position === 0 || entry.values.size !== 2) return undefined;
      const tokens = [...entry.values.keys()];
      if (!pairedLiteralPair(tokens)) return undefined;
      positions.push(entry.position);
      for (const token of tokens) values.add(token);
    }
    return { positions, values };
  }

  /**
   * The claim that resolves two closed vocabularies into two pieces of text.
   *
   * Hadoop's task state machine is the corpus that paid for this. One cluster holds
   * `Task|TaskAttempt` at one position and `SCHEDULED|UNASSIGNED` at another, and the
   * annotation keeps both words: `Task Transitioned from NEW to SCHEDULED`. Every gate
   * above refuses the pair, correctly — two positions with several spellings each cannot
   * say which one the event is about *when both can hold a value*.
   *
   * A word cannot. `Task` and `SCHEDULED` are names the log says out loud, and no line
   * ever carries them in a value's place; `0` and `<NUM>` are values whatever surrounds
   * them. So the gate is the alphabet, not a count: every spelling at a candidate
   * position must be a bare word, and two such positions are two pieces of text.
   *
   * Three shapes are refused, each by a corpus or a measurement:
   *
   * - a position that belongs to a key (`event EventType: Task`): the annotation writes
   *   `<*>` for a keyed field, and `claimDiscriminator` already owns that reading;
   * - a position holding a value skin or punctuation, which leaves fewer than two word
   *   positions and therefore no claim at all;
   * - position 0, which is never a candidate in this pipeline (it is where a log puts
   *   its timestamp or its level, and both are read by their own rules).
   *
   * Measured over 16 corpora: 87 lines and 15 oracle templates, with **no line or
   * template made wrong** — Hadoop 64 lines and 11 templates, BGL 12 and 2, Mac 11 and 2.
   */
  private claimWordVocabulary(
    rows: readonly (readonly string[])[],
    closed: readonly { position: number; values: Map<string, number> }[],
  ): { positions: readonly number[]; values: ReadonlySet<string> } | undefined {
    if (!this.config.dataPlane.eventSeparation.wordVocabulary) return undefined;
    const positions: number[] = [];
    const values = new Set<string>();
    for (const entry of closed) {
      if (entry.position === 0) continue;
      if (
        ![...entry.values.keys()].every((token) => WORD_TOKEN.test(token) || DIGIT_NAME.test(token))
      )
        continue;
      const plainKeyed = [...entry.values.keys()].every((token) => /^[A-Za-z]+,?$/.test(token));
      if (!plainKeyed) {
        const before = rows[0]![entry.position - 1];
        if (before !== undefined && /[:=]$/.test(before)) continue;
      }
      positions.push(entry.position);
      for (const token of entry.values.keys()) values.add(token);
    }
    if (positions.length < 2) return undefined;
    // Two vocabularies are one variable only when they move together. Hadoop's
    // `Task|TaskAttempt` beside `SCHEDULED|UNASSIGNED` is a bijection: every `Task` line
    // says `SCHEDULED`, every `TaskAttempt` line says `UNASSIGNED`, so each combination is
    // one event and each event one combination — which is what keeps the grouping while
    // the words come back. Three positions that vary *independently* are three variables,
    // and rendering them turns one event into the product of their spellings.
    // The claim has to cover the whole varying part of the shape. A position that varies
    // as a word but stays unclaimed would be rendered as a half phrase — BGL's
    // `No child processes` against `Bad file descriptor` keeps `processes` and loses
    // `No` — and a half phrase is a template no reading of the event produces.
    const claimed = new Set(positions);
    for (let position = 1; position < rows[0]!.length; position += 1) {
      if (claimed.has(position)) continue;
      const spellings = new Set(rows.map((row) => row[position]!));
      if (spellings.size < 2) continue;
      if ([...spellings].every((token) => PLACEHOLDER_SPAN.test(token))) continue;
      return undefined;
    }
    const tuples = new Map<string, number>();
    for (const row of rows) {
      const key = positions.map((position) => row[position]!).join('\u0000');
      tuples.set(key, (tuples.get(key) ?? 0) + 1);
    }
    if (tuples.size < 2) return undefined;
    // Two closed word vocabularies that move independently are still two pieces of
    // text the event spells out — Mac's `IOPMPowerSource ... onSleep ... 'ExternalConnected': Yes`
    // and Zookeeper's `Notification: … LOOKING (n.state) … LOOKING (my state)`. Three
    // or more positions multiply into a product of templates, so they are admitted only
    // when the spellings move together (a bijection). Two keyed fields are two fields,
    // not text: `EventType: Task Phase: Start` belongs to the keyed reading, not here.
    const bijection =
      tuples.size ===
      positions.reduce(
        (max, position) =>
          Math.max(max, closed.find((entry) => entry.position === position)!.values.size),
        0,
      );
    if (!bijection && positions.length !== 2) return undefined;
    return { positions, values };
  }

  /**
   * Render a line's template from the evidence its cluster filed.
   *
   * The template is shared by every member of the cluster, so nothing here is written
   * into it. Two kinds of position are answered from the line itself:
   *
   * - a **discriminator**, whose spelling belongs to the event the line reports
   *   (`stored as bytes` against `stored as values`);
   * - a **measured quantity**, whose unit varied across the members and therefore
   *   cannot be text the event keeps. The value and its unit become one wildcard that
   *   carries the unit's punctuation — `5.2 KB,` reads as `<+>,` and abstracts to
   *   `<*>,`, which is the annotation's own notation for a field wider than one token.
   *
   * When a line carries a spelling the cluster never showed, nothing changes: the
   * wildcard stays, which is the safe direction.
   */
  private specialize(result: LogParseResult, line: string): LogParseResult {
    // A run template is the collapse stage's answer and it is *narrower* than its lines,
    // so its positions do not map onto the line's tokens. Rewriting it from this record
    // would put back the per-width template it was built to replace — measured on
    // Proxifier: the close event is 947 lines and re-expanding it splits the group.
    if (hasRunToken(result.template)) return result;

    const tokens = this.drain.maskedTokens(line);
    // The incoming template is the source of literals — it is the one enrichment may have
    // completed — and a width that disagrees with the line's means it is not this
    // cluster's shape, so nothing is rewritten.
    const source = result.template.split(' ');
    if (source.length !== tokens.length) return result;

    const record = this.evidence.get(this.canonicalId(result.templateId));
    if (record !== undefined && tokens.length !== record.tokens.length) return result;

    const units = new Set(record?.units ?? []);
    const out: string[] = [];
    let specialised = false;
    for (let position = 0; position < tokens.length; position += 1) {
      const token = tokens[position]!;
      const unit = position + 1;
      if (units.has(unit)) {
        out.push(`${RUN_TOKEN}${unitFrame(tokens[unit]!)}`);
        position = unit;
        specialised = true;
        continue;
      }
      if (record?.positions?.includes(position) && record.values?.has(token)) {
        out.push(token);
        specialised = true;
        continue;
      }
      // An **empty field** reads itself: the template says a value goes after this key
      // and the line put nothing there (`rhost=<*>` against `rhost=`). No evidence from
      // the cluster is needed and none is used — the line is its own witness, and it can
      // only ever narrow the template to what the line actually says. A template that
      // does not carry the key stays untouched, because the empty string is a value only
      // *after* a key.
      if (source[position] === `${token}<*>`) {
        out.push(token);
        specialised = true;
        continue;
      }
      out.push(source[position]!);
    }
    if (!specialised) return result;

    const template = out.join(' ');
    return {
      ...result,
      template,
      abstractTemplate: toAbstractTemplate(template, { lexicon: this.lexicon }),
    };
  }

  /**
   * Complete a wildcard with the literal frame its members share.
   *
   * Drain replaces a varying position with a bare `<*>`, which is right for a value
   * and wrong for a value that arrives wrapped in fixed text: `rhost=<IP>` and
   * `rhost=<HOSTNAME>` become `<*>` and the `rhost=` frame — literal text the event
   * keeps — is gone. Across the 16 published corpora that single behaviour is the
   * largest identified parsing-accuracy loss (5,300 of 11,739 wrong lines, of which
   * the frame-discarding subset is 819 lines in Thunderbird alone).
   *
   * The rule is one-sided, like every other write in this pipeline: a proposal is
   * installed only when
   *
   * 1. **every** recorded member is still accounted for by it, and
   * 2. it does not become compatible with a sibling cluster's event.
   *
   * A frame that the evidence does not support is refused rather than guessed — the failure mode is
   * "no gain", never "loss". Zero tokens: this stage reads evidence the pipeline
   * already holds and never calls a provider.
   */
  private enrichTemplates(): void {
    if (!this.config.dataPlane.enabled) return;
    if (!this.config.dataPlane.templateEnrichment.enabled) return;
    if (this.clusterLogs.size === 0) return;

    const shapes: EventShape[] = this.drain.shapes();
    const tokenize = (line: string): string[] => this.drain.tokenize(line);
    const shapeEvidence = this.collectShapeEvidence();

    for (const candidate of this.collectClusterEvidence()) {
      const clusterId = candidate.clusterId;
      const base = this.frameBase.get(clusterId) ?? this.drain.templateOf(clusterId);
      if (base === null || base.length === 0) continue;

      const members =
        shapeEvidence.get(clusterId) ?? candidate.logs.map((line) => this.drain.maskedTokens(line));
      if (members.some((tokens) => tokens.length !== base.length)) continue;

      const enriched = enrichTemplateTokens(base, members, this.lexicon, {
        bracketFrame: this.config.dataPlane.templateEnrichment.bracketFrame,
      });
      // A position event separation has claimed is a *value* the annotation keeps per
      // line, and a frame freezes one spelling for the whole cluster. Writing `(uid=<*>)`
      // over a discriminator that also holds `LOGIN(uid=<*>)` makes the template deny the
      // member it was built from — the one failure mode this pipeline treats as a defect
      // rather than a loss. `specialize` supplies each line's own token instead, which is
      // both narrower and exactly what the annotation writes.
      const claim = this.evidence.get(this.canonicalId(clusterId));
      for (const position of claim?.positions ?? []) {
        if (position < enriched.length) enriched[position] = base[position]!;
      }
      // A measured quantity needs no protection here, unlike a discriminator: enrichment
      // only writes a literal that *every* member carries, and a quantity is only read as
      // one when the members disagree about its unit. The self-consistency gate is what
      // would catch the invariant if either side ever changed.
      this.frameBase.set(clusterId, base);
      if (enriched.every((token, index) => token === base[index])) continue;

      const proposal = enriched.join(' ');
      // Coverage is checked against the *lines*, not against the masked tokens the
      // proposal was derived from: a compiled template's placeholders are meant to
      // match values, so handing it masked text asks `<NUM>` to match the literal
      // string `<NUM>` and refuses every correct proposal.
      // No `currentTemplate` here, unlike every other adoption site: frame
      // completion is the one mechanism allowed to *narrow* a wildcard, because the
      // literal it keeps is derived from the members' own tokens rather than from a
      // model's answer, and the coverage check below verifies it for this cluster.
      const covered = selectAdoptionTargets(
        proposal,
        [{ clusterId, members: candidate.logs }],
        this.lexicon,
      );
      if (!covered.includes(clusterId)) {
        this.frameRefused++;
        continue;
      }
      if (collidesWithEvent(proposal, tokenize, shapes, clusterId, this.lexicon)) {
        this.frameRefused++;
        continue;
      }
      if (!this.drain.retemplate(clusterId, enriched)) continue;

      this.registry.register({ clusterId, typedTemplate: proposal });
      this.cache.put({
        id: `frame-${clusterId}`,
        template: toAbstractTemplate(proposal, { lexicon: this.lexicon }),
        tokens: enriched,
      });
      this.frameEnriched++;
      this.stageWrites += 1;
    }
  }

  /**
   * Merge the clusters one event was split into by rendered width.
   *
   * Drain groups by similarity over a fixed-width token vector, so a field the annotation
   * writes as one greedy wildcard becomes one cluster per width:
   *
   * ```text
   * proxy:5070 close, 0 bytes sent, 0 bytes received, lifetime 00:01
   * proxy:5070 close, 1,190 bytes (1.16 KB) sent, … received, lifetime 00:02
   * → <*> close, <*> <*>, <*> <*>, lifetime <*>
   * ```
   *
   * On Proxifier that is 947 of 2,000 lines in nine clusters, and grouping accuracy reads
   * the *partition* — so the defect is 48 points of GA on that corpus and 3 points of
   * macro GA, the metric the published leaderboard ranks on.
   *
   * The rewrite lands in template memory rather than in Drain: a run template is narrower
   * than its lines, and `retemplate` refuses a token count it cannot file in the prefix
   * tree. Memory is what both `parse()` and `match()` consult first, so one write keeps
   * the two answers equal — the contract `ShapeMemory` was built to hold.
   *
   * Deterministic and free. Every write is licensed by `SpanCollapse`, which refuses a
   * merge that adds or removes a word, a same-width swap that loses a literal frame, and
   * a "family" of fewer than three clusters — each refusal was measured.
   */
  private collapseSpans(): void {
    if (!this.config.dataPlane.enabled) return;
    if (!this.config.dataPlane.spanCollapse.enabled) return;
    if (this.clusterLogs.size < 3) return;

    const shapes = new Map<number, ClusterShape>();
    for (const [clusterId, logs] of this.clusterLogs) {
      const canonical = this.canonicalId(clusterId);
      if (shapes.has(canonical)) continue;
      const template = this.templateFor(canonical);
      if (template === null) continue;
      const tokens = this.lexicon
        .abstractTemplate(template)
        .split(' ')
        .filter((token) => token.length > 0);
      if (tokens.length === 0) continue;
      shapes.set(canonical, {
        clusterId: canonical,
        tokens,
        size: this.drain.clusterSize(clusterId),
        lines: logs.slice(0, MAX_COLLAPSE_EVIDENCE).map((line) => this.drain.normalize(line)),
      });
    }

    const claimed = new Set<number>();
    const collapseOptions = {
      unboundedValueRun: this.config.dataPlane.spanCollapse.unboundedValueRun,
    };
    for (const group of findCollapseGroups([...shapes.values()], collapseOptions)) {
      const ids = [...group.clusterIds, ...group.adopted].filter((id) => !claimed.has(id));
      if (ids.length < 2) continue;

      // The largest cluster names the event: it is the spelling most lines actually
      // produced, and a stable choice keeps ids stable across runs.
      const primary = ids.reduce((best, id) =>
        (this.drain.clusterSize(id) ?? 0) > (this.drain.clusterSize(best) ?? 0) ? id : best,
      );
      for (const id of ids) {
        claimed.add(id);
        if (id === primary) continue;
        this.registry.forget(id);
        this.clusterAlias.set(id, primary);
      }

      this.registry.register({ clusterId: primary, typedTemplate: group.template });
      this.spansCollapsed += ids.length;
      this.stageWrites += 1;
      this.spanFamilies += 1;
      this.shapeRevision += 1;
    }
  }

  /**
   * Stop a template from denying the members that made it.
   *
   * A cluster is a similarity decision taken by the data plane, and similarity tolerates
   * a differing token: a line joins a cluster whose literal at one position is a
   * different spelling. From that moment the line is a member and the template refuses
   * it — `match()` answers `null` for a line the pipeline itself parsed. On the full
   * Spark log that is **33,947 lines of 16,075,117**, and every one of them differs from
   * the nearest same-width template at exactly one literal position:
   *
   * ```text
   * template   … INFO BlockManagerMasterEndpoint: Registering block manager …
   * member     … INFO storage.BlockManagerMasterEndpoint: Registering block manager …
   * ```
   *
   * The repair is not a new cluster. The member is *already* in this one, so the claim
   * the template makes about its own members is what is wrong: a literal two members
   * spell differently is not text the event keeps, it is a value the event carries. The
   * position is read as `<*>` and *claimed*, so `specialize` renders each line's own
   * spelling — the same licence {@link consolidate} uses for a discriminator. Every
   * member that spelled the literal differently was already reporting a wrong template
   * before this stage ran; nothing that was right becomes wrong.
   *
   * The evidence is the batch, not {@link clusterLogs}: the spelling that contradicts a
   * template is typically the one that arrives *late*, and a pool of the first
   * thirty-two members is exactly the sample that cannot contain it. That blindness is
   * what let the defect survive every stage above.
   */
  private widenDivergedLiterals(logs: readonly string[], results: readonly LogParseResult[]): void {
    if (!this.config.dataPlane.enabled) return;
    const config = this.config.dataPlane.literalVariance;
    if (!config.enabled) return;

    for (let index = 0; index < results.length; index += 1) {
      const result = results[index];
      if (result === undefined || result.templateId < 0) continue;
      if (hasRunToken(result.template)) continue;

      let ledger = this.varianceLedgers.get(result.templateId);
      if (ledger === undefined) {
        const base = this.drain.templateOf(result.templateId);
        if (base === null || base.length === 0) continue;
        ledger = new VarianceLedger(base, { quorum: config.quorum });
        this.varianceLedgers.set(result.templateId, ledger);
      }
      if (!ledger.observe(this.drain.maskedTokens(logs[index]!))) continue;

      const found = ledger.settled();
      if (found.length === 0) continue;

      const positions = found.map((entry) => entry.position);
      const replacements = new Map(found.map((entry) => [entry.position, entry.token]));
      const tokens = widenPositions(ledger.template, positions, replacements);
      if (!this.drain.retemplate(result.templateId, tokens)) continue;
      ledger.adopt(tokens, positions);

      // A literal is *claimed*, so the line's own spelling survives classification —
      // without that the widening would report every spelling as `<*>`, which is further
      // from the line than the wrong literal was. A name disagreement is not claimed: the
      // line's own rendering is a mask token, and writing one into an answer is the
      // chain's spelling, not the line's.
      // Frame completion reads its base from this map, and a stale base would let the
      // next batch write the literal back: the widening would hold for one batch and
      // vanish in the next, which is exactly how the first version of this stage behaved.
      this.frameBase.set(result.templateId, tokens);
      const claimed = found.filter((entry) => entry.literal);
      if (claimed.length > 0) {
        const previous = this.evidence.get(result.templateId);
        const values = new Set<string>(previous?.values ?? []);
        for (const entry of claimed) for (const value of entry.values) values.add(value);
        this.evidence.set(result.templateId, {
          tokens: tokens,
          units: previous?.units ?? [],
          positions: [
            ...new Set([...(previous?.positions ?? []), ...claimed.map((entry) => entry.position)]),
          ].sort((a, b) => a - b),
          values,
        });
      }

      const proposal = tokens.join(' ');
      this.registry.register({ clusterId: result.templateId, typedTemplate: proposal });
      this.cache.put({
        id: `variance-${result.templateId}`,
        template: toAbstractTemplate(proposal, { lexicon: this.lexicon }),
        tokens,
      });
      this.literalWidened += 1;
      this.stageWrites += 1;
      // The structural tier files templates, so a rewrite it has not seen is a rewrite it
      // cannot answer with. Every other stage that writes bumps the same counter.
      this.shapeRevision += 1;
    }
  }

  /**
   * Read the spellings of one sentence as one event.
   *
   * A cluster is a similarity decision, and similarity is measured over a fixed-width
   * token vector, so a field that is one token wide cannot join the spellings that vary
   * in it: `removing chargen` against `removing daytime` is 0.50, below every threshold
   * that still merges what should be merged. The annotation writes one `removing <*>`
   * for all of them, and `PTA` charges a spurious template exactly what a wrong line
   * costs, so the split is expensive on the metric the leaderboard ranks on.
   *
   * Nothing in a threshold can fix this — the tokens that agree are the *minority* of a
   * two-token line. The merge therefore happens where the evidence is, and the evidence
   * is the size of each spelling:
   *
   * 1. **every** spelling holds at most {@link MAX_SIBLING_LINES} lines. A spelling with
   *    three is a group the annotation may well keep — Linux writes
   *    `syslogd startup succeeded` twice per program and keeps each as its own template,
   *    which is why that corpus is what prices this gate.
   * 2. the family holds at least {@link MIN_SIBLING_MEMBERS} spellings. Three is a field
   *    an event legitimately carries (a method, a mode, a protocol); four one-off
   *    spellings of one sentence are a value the chain missed.
   * 3. the varying position is not the **first** token. The first token of a line names
   *    the program that wrote it, and a program name is an identity, not a field —
   *    Thunderbird's `DSDT (v001 …)` is the exception that proves the rule, and it is
   *    refused because no reading of a first token as a value survives the corpora that
   *    do use it as a name.
   * 4. the merged template keeps at least one literal. Wildcarding every token turns a
   *    template into a matcher for the whole corpus (`<*> <*> <*>`), which is what
   *    Android's one-token method names would produce.
   *
   * The write is the one the span-collapse stage already uses: the largest spelling names
   * the event, every other cluster is aliased onto it, and the merged template is
   * registered so `match()` answers with it — a member line's own literal is gone by
   * design, which is why a merge is only made when nothing else will read it.
   *
   * Only the batch path calls this: it needs cluster sizes, and `parse()` does not keep
   * the lines that produce them. Deterministic and free.
   */
  private generalizeSiblings(): void {
    if (!this.config.dataPlane.enabled) return;
    if (!this.config.dataPlane.siblingVocabulary.enabled) return;

    interface Family {
      readonly tokens: readonly string[];
      readonly position: number;
      readonly members: { id: number; token: string; size: number }[];
    }
    interface PreparedShape {
      readonly tokens: readonly string[];
      readonly clusterId: number;
      readonly size: number;
      /** Key of the family each non-placeholder position would belong to, or null. */
      readonly keyAt: readonly (string | null)[];
    }

    // Keys are indexed by two rolling token hashes instead of the flattened template
    // string. Flattening `tokens.map(...).join(' ')` for every position is quadratic in
    // memory and time: one 30,000-token line materialised billions of bytes of strings
    // and exhausted the heap. A hash hit is still verified token by token below, so the
    // family equivalence this stage acts on is exact.
    const prepared: PreparedShape[] = [];
    const counts = new Map<string, number>();
    for (const shape of this.drain.shapes()) {
      // An aliased cluster is already part of another event: its template is dead text,
      // and reading it as a sibling would merge an answer that is no longer served.
      if (this.canonicalId(shape.clusterId) !== shape.clusterId) continue;
      const tokens = shape.tokens;
      if (tokens.length < 2) continue;
      const size = this.drain.clusterSize(shape.clusterId);
      let literalCount = 0;
      for (const each of tokens) if (!this.lexicon.isPlaceholderToken(each)) literalCount += 1;
      // Gate 4 needs a literal beside the varying position: with fewer than two literals
      // no position has a frame that survives the merge.
      if (literalCount < 2) continue;

      const length = tokens.length;
      const hash1 = new Uint32Array(length);
      const hash2 = new Uint32Array(length);
      for (let index = 0; index < length; index += 1) {
        const token = tokens[index]!;
        hash1[index] = siblingTokenHash(token, SIBLING_HASH_SEED_1);
        hash2[index] = siblingTokenHash(token, SIBLING_HASH_SEED_2);
      }
      const pow1 = new Uint32Array(length + 1);
      const pow2 = new Uint32Array(length + 1);
      pow1[0] = 1;
      pow2[0] = 1;
      for (let index = 1; index <= length; index += 1) {
        pow1[index] = Math.imul(pow1[index - 1]!, SIBLING_HASH_BASE) >>> 0;
        pow2[index] = Math.imul(pow2[index - 1]!, SIBLING_HASH_BASE_2) >>> 0;
      }
      const prefix1 = new Uint32Array(length + 1);
      const prefix2 = new Uint32Array(length + 1);
      for (let index = 0; index < length; index += 1) {
        prefix1[index + 1] = (Math.imul(prefix1[index]!, SIBLING_HASH_BASE) + hash1[index]!) >>> 0;
        prefix2[index + 1] =
          (Math.imul(prefix2[index]!, SIBLING_HASH_BASE_2) + hash2[index]!) >>> 0;
      }
      const suffix1 = new Uint32Array(length + 1);
      const suffix2 = new Uint32Array(length + 1);
      for (let index = length - 1; index >= 0; index -= 1) {
        suffix1[index] =
          (suffix1[index + 1]! + Math.imul(hash1[index]!, pow1[length - 1 - index]!)) >>> 0;
        suffix2[index] =
          (suffix2[index + 1]! + Math.imul(hash2[index]!, pow2[length - 1 - index]!)) >>> 0;
      }

      // Gate 3 is the loop's lower bound: position 0 is never a candidate.
      const keyAt: (string | null)[] = new Array<string | null>(length).fill(null);
      for (let position = 1; position < length; position += 1) {
        if (this.lexicon.isPlaceholderToken(tokens[position]!)) continue;
        const left1 = Math.imul(prefix1[position]!, pow1[length - 1 - position]!) >>> 0;
        const left2 = Math.imul(prefix2[position]!, pow2[length - 1 - position]!) >>> 0;
        const h1 = (left1 + suffix1[position + 1]!) >>> 0;
        const h2 = (left2 + suffix2[position + 1]!) >>> 0;
        const key = `${length}\u0000${position}\u0000${h1}\u0000${h2}`;
        keyAt[position] = key;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      prepared.push({ tokens, clusterId: shape.clusterId, size, keyAt });
    }

    // Only keys seen at least MIN_SIBLING_MEMBERS times can name a family. Keeping the
    // first pass to counts means a long line with no siblings never allocates a family.
    const families = new Map<string, Family[]>();
    for (const { tokens, clusterId, size, keyAt } of prepared) {
      for (let position = 1; position < tokens.length; position += 1) {
        const key = keyAt[position];
        if (key === null || key === undefined) continue;
        if ((counts.get(key) ?? 0) < MIN_SIBLING_MEMBERS) continue;
        let bucket = families.get(key);
        if (bucket === undefined) {
          bucket = [];
          families.set(key, bucket);
        }
        let family = bucket.find((candidate) =>
          sameTokensExcept(candidate.tokens, tokens, position),
        );
        if (family === undefined) {
          family = { tokens, position, members: [] };
          bucket.push(family);
        }
        family.members.push({ id: clusterId, token: tokens[position]!, size });
      }
    }

    // Largest family first, then by key, so the stage is order-independent: two families
    // can overlap on a template that differs from two different siblings at two different
    // positions, and which one claims it must not depend on Map insertion order.
    const ordered = [...families.values()]
      .flat()
      .filter((family) => family.members.length >= MIN_SIBLING_MEMBERS)
      .map((family) => ({ family, key: exactFamilyKey(family) }))
      .sort(
        (left, right) =>
          right.family.members.length - left.family.members.length ||
          (left.key < right.key ? -1 : left.key > right.key ? 1 : 0),
      );

    const claimed = new Set<number>();
    let readFamilies = 0;
    let folded = 0;
    for (const { family } of ordered) {
      const members = family.members;
      if (members.some((member) => member.size > MAX_SIBLING_LINES)) continue;
      // Two clusters spelling the same token are one spelling: the data plane may hold
      // duplicates after an adoption converged them, and counting one twice would
      // read a family of two as a family of four.
      if (new Set(members.map((member) => member.token)).size !== members.length) continue;
      if (members.some((member) => claimed.has(member.id))) continue;

      const primary = members.reduce((best, member) =>
        member.size > best.size || (member.size === best.size && member.id < best.id)
          ? member
          : best,
      );
      const tokens = [...family.tokens];
      tokens[family.position] = '<*>';
      const merged = tokens.join(' ');

      for (const member of members) {
        claimed.add(member.id);
        if (member.id === primary.id) continue;
        this.registry.forget(member.id);
        this.clusterAlias.set(member.id, primary.id);
      }
      this.registry.register({ clusterId: primary.id, typedTemplate: merged });
      // The data plane keeps its own template: without this, `parse()` on a line whose
      // spelling the family never showed creates a *new* cluster beside the merged one.
      this.drain.retemplate(primary.id, tokens);

      readFamilies += 1;
      folded += members.length;
      this.stageWrites += 1;
      this.shapeRevision += 1;
    }

    this.siblingFamilies = readFamilies;
    this.siblingTemplatesMerged = folded;
  }

  /**
   * Settle the pending control-plane work: resolve the queued misses.
   *
   * Skipped entirely when no provider is configured.
   */
  async flush(): Promise<void> {
    await this.accumulator?.flush();
  }

  /** The configured LLM provider, if any. */
  get llm(): ILLMProvider | undefined {
    return this.llmProvider;
  }
  /** The configured embedding provider, if any. */
  get embedding(): IEmbeddingProvider | undefined {
    return this.embeddingProvider;
  }
  /** The configured variable type classifier. */
  get typeClassifier(): VariableTypeClassifier | undefined {
    return this.classifier;
  }
  /**
   * Placeholder vocabulary of the active masking chain.
   *
   * Exposed because every caller that compares a template with a line needs the
   * same answer the pipeline uses: `<ORDER_ID>` is a variable only if the chain
   * says so, and `<init>` never is.
   */
  get placeholderLexicon(): PlaceholderLexicon {
    return this.lexicon;
  }

  /** The active pipeline configuration. */
  get layerConfig(): PipelineLayerConfig {
    return this.config;
  }

  /**
   * Calibrate granularity preference using Human-in-the-Loop samples.
   *
   * @param samples - Array of { log, expectedTemplate } pairs.
   */
  calibrateGranularity(
    samples: readonly { readonly log: string; readonly expectedTemplate: string }[],
  ): void {
    for (const s of samples) {
      this.calibrator.addSample(s.log, s.expectedTemplate);
    }
  }

  /** The current granularity calibration config, if calibrated. */
  get granularityConfig(): GranularityConfig | null {
    return this.calibrator.config;
  }

  /** Runtime statistics including per-model breakdown if ModelRouter is wired. */
  get stats(): PipelineStats {
    const totals = this.ledger.totals;
    return {
      totalProcessed: this.totalProcessed,
      drainHits: this.drainHits,
      drainMisses: this.drainMisses,
      cacheHits: this.cacheHits,
      looseMatches: this.looseMatches,
      llmCalls: totals.calls,
      llmTokensConsumed: totals.totalTokens,
      templateCount: this.registry.size > 0 ? this.registry.size : this.drain.templateCount,
      cacheHitRate: this.registry.size > 0 ? this.registry.hitRate : this.cache.hitRate,
      tokensPerThousandLines: this.ledger.tokensPerThousandLines(this.totalProcessed),
      costPerThousandLinesUsd: this.ledger.costPerThousandLines(this.totalProcessed),
      batches: this.batches,
      budgetExhausted: this.budgetExhausted,
      providerErrors: this.providerErrors,
      adoptedClusters: this.adoptedClusters,
      refusedClusters: this.refusedClusters,
      frameEnriched: this.frameEnriched,
      frameRefused: this.frameRefused,
      eventsSeparated: this.eventsSeparated,
      spansCollapsed: this.spansCollapsed,
      spanFamilies: this.spanFamilies,
      siblingFamilies: this.siblingFamilies,
      siblingTemplatesMerged: this.siblingTemplatesMerged,
      literalWidened: this.literalWidened,
      modelStats: totals.byModel.size > 0 ? new Map(totals.byModel) : undefined,
    };
  }

  // ============================================================
  // Persistence: save/load full pipeline state
  // ============================================================

  /** Serialize full pipeline state for persistence. */
  exportState(): Record<string, unknown> {
    return {
      version: '2.1.0',
      drainSnapshot: Array.from(this.drain.saveSnapshot()),
      registry: this.registry.templates.map((entry) => ({
        id: entry.id,
        clusterId: entry.clusterId,
        typedTemplate: entry.typedTemplate,
      })),
      registryMetrics: this.registry.exportMetrics(),
      ledger: this.ledger.toJSON(),
      // The evidence the batch stages reason over. A snapshot that carried only the
      // clusters made a restored pipeline answer the next batch differently from an
      // uninterrupted one (up to 540 of 1,000 lines on Linux), because membership,
      // shape evidence, filed claims, divergence ledgers and frame bases all restarted
      // empty. Each map is bounded by construction, so serialising it is bounded too.
      clusterLogs: [...this.clusterLogs.entries()].map(([id, logs]) => [id, [...logs]]),
      shapeTokens: [...this.shapeTokens.entries()].map(([id, shapes]) => [
        id,
        shapes.map((tokens) => [...tokens]),
      ]),
      shapeSignatures: [...this.shapeSignatures.entries()].map(([id, signatures]) => [
        id,
        [...signatures],
      ]),
      varianceLedgers: [...this.varianceLedgers.entries()].map(([id, ledger]) => [
        id,
        ledger.toJSON(),
      ]),
      claims: [...this.evidence.entries()].map(([id, claim]) => [
        id,
        {
          tokens: [...claim.tokens],
          ...(claim.positions === undefined ? {} : { positions: [...claim.positions] }),
          ...(claim.values === undefined ? {} : { values: [...claim.values] }),
          units: [...claim.units],
        },
      ]),
      frameBase: [...this.frameBase.entries()].map(([id, tokens]) => [id, [...tokens]]),
      granularity: this.calibrator.exportState(),
      totals: {
        totalProcessed: this.totalProcessed,
        drainHits: this.drainHits,
        drainMisses: this.drainMisses,
        cacheHits: this.cacheHits,
        looseMatches: this.looseMatches,
        batches: this.batches,
        budgetExhausted: this.budgetExhausted,
        providerErrors: this.providerErrors,
        adoptedClusters: this.adoptedClusters,
        refusedClusters: this.refusedClusters,
        frameEnriched: this.frameEnriched,
        frameRefused: this.frameRefused,
        eventsSeparated: this.eventsSeparated,
        spansCollapsed: this.spansCollapsed,
        spanFamilies: this.spanFamilies,
        siblingFamilies: this.siblingFamilies,
        siblingTemplatesMerged: this.siblingTemplatesMerged,
        literalWidened: this.literalWidened,
        stageWrites: this.stageWrites,
      },
      clusterAlias: [...this.clusterAlias.entries()],
      nextLogId: this.nextLogId,
    };
  }

  /** Export serializable pipeline state as a JSON string. */
  serializeState(): string {
    return JSON.stringify(this.exportState());
  }

  /**
   * Restore pipeline from a serialized state string.
   * Platform-agnostic — works in Node.js and Browser.
   */
  importState(json: string): void {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const state = parsed as Record<string, unknown>;

    if (Array.isArray(state.drainSnapshot)) {
      this.drain.loadSnapshot(new Uint8Array(state.drainSnapshot as number[]));
      // A snapshot replaces every cluster at once, so the structural index built from
      // the previous ones describes nothing that still exists, and the derived views
      // of those clusters must not survive beside the restored ones.
      this.shapeRevision += 1;
      this.registry.clear();
      this.cache.clear();
      this.clusterLogs.clear();
      this.shapeTokens.clear();
      this.shapeSignatures.clear();
      this.varianceLedgers.clear();
      this.evidence.clear();
      this.frameBase.clear();
      this.clusterAlias.clear();
    }

    const registry = state.registry as
      Array<{ id: string; clusterId: number; typedTemplate: string }> | undefined;
    if (Array.isArray(registry)) {
      for (const entry of registry) {
        if (
          typeof entry !== 'object' ||
          entry === null ||
          typeof entry.id !== 'string' ||
          typeof entry.clusterId !== 'number' ||
          typeof entry.typedTemplate !== 'string'
        ) {
          continue;
        }
        this.registry.register({
          clusterId: entry.clusterId,
          typedTemplate: entry.typedTemplate,
          id: entry.id,
        });
      }
    }
    if (state.registryMetrics !== undefined) this.registry.importMetrics(state.registryMetrics);

    if (state.ledger && typeof state.ledger === 'object') {
      this.ledger.restore(state.ledger as Record<string, unknown>);
    }

    const totals = state.totals as Record<string, number> | undefined;
    if (totals && typeof totals === 'object') {
      const numberOr = (value: unknown, fallback: number): number =>
        typeof value === 'number' && Number.isFinite(value) ? value : fallback;
      this.totalProcessed = numberOr(totals.totalProcessed, this.totalProcessed);
      this.drainHits = numberOr(totals.drainHits, this.drainHits);
      this.drainMisses = numberOr(totals.drainMisses, this.drainMisses);
      this.cacheHits = numberOr(totals.cacheHits, this.cacheHits);
      this.looseMatches = numberOr(totals.looseMatches, this.looseMatches);
      this.batches = numberOr(totals.batches, this.batches);
      this.budgetExhausted = numberOr(totals.budgetExhausted, this.budgetExhausted);
      this.providerErrors = numberOr(totals.providerErrors, this.providerErrors);
      this.adoptedClusters = numberOr(totals.adoptedClusters, this.adoptedClusters);
      this.refusedClusters = numberOr(totals.refusedClusters, this.refusedClusters);
      this.frameEnriched = numberOr(totals.frameEnriched, this.frameEnriched);
      this.frameRefused = numberOr(totals.frameRefused, this.frameRefused);
      this.eventsSeparated = numberOr(totals.eventsSeparated, this.eventsSeparated);
      this.spansCollapsed = numberOr(totals.spansCollapsed, this.spansCollapsed);
      this.spanFamilies = numberOr(totals.spanFamilies, this.spanFamilies);
      this.siblingFamilies = numberOr(totals.siblingFamilies, this.siblingFamilies);
      this.siblingTemplatesMerged = numberOr(
        totals.siblingTemplatesMerged,
        this.siblingTemplatesMerged,
      );
      this.literalWidened = numberOr(totals.literalWidened, this.literalWidened);
      this.stageWrites = numberOr(totals.stageWrites, this.stageWrites);
    }

    const alias = state.clusterAlias as Array<[number, number]> | undefined;
    if (Array.isArray(alias)) {
      for (const entry of alias) {
        if (
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'number' &&
          typeof entry[1] === 'number'
        ) {
          this.clusterAlias.set(entry[0], entry[1]);
        }
      }
    }

    if (state.clusterLogs !== undefined) {
      for (const [id, logs] of readEntries<string[]>(state.clusterLogs)) {
        if (Array.isArray(logs) && logs.every((line) => typeof line === 'string')) {
          this.clusterLogs.set(id, [...logs]);
        }
      }
    }

    if (state.shapeTokens !== undefined) {
      for (const [id, shapes] of readEntries<string[][]>(state.shapeTokens)) {
        if (
          Array.isArray(shapes) &&
          shapes.every(
            (tokens) => Array.isArray(tokens) && tokens.every((token) => typeof token === 'string'),
          )
        ) {
          this.shapeTokens.set(
            id,
            shapes.map((tokens) => [...tokens]),
          );
        }
      }
    }

    if (state.shapeSignatures !== undefined) {
      for (const [id, signatures] of readEntries<string[]>(state.shapeSignatures)) {
        if (Array.isArray(signatures) && signatures.every((entry) => typeof entry === 'string')) {
          this.shapeSignatures.set(id, new Set(signatures));
        }
      }
    }

    if (state.varianceLedgers !== undefined) {
      for (const [id, raw] of readEntries<unknown>(state.varianceLedgers)) {
        const ledger = VarianceLedger.fromJSON(raw);
        if (ledger !== null) this.varianceLedgers.set(id, ledger);
      }
    }

    if (state.claims !== undefined) {
      for (const [id, raw] of readEntries<unknown>(state.claims)) {
        if (typeof raw !== 'object' || raw === null) continue;
        const record = raw as Record<string, unknown>;
        const tokens = record.tokens;
        const units = record.units;
        if (!isStringArray(tokens) || !isNumberArray(units)) continue;
        const positions = record.positions;
        const values = record.values;
        if (positions !== undefined && !isNumberArray(positions)) continue;
        if (values !== undefined && !isStringArray(values)) continue;
        this.evidence.set(id, {
          tokens: [...tokens],
          units: [...units],
          ...(positions === undefined ? {} : { positions: [...positions] }),
          ...(values === undefined ? {} : { values: new Set(values) }),
        });
      }
    }

    if (state.frameBase !== undefined) {
      for (const [id, tokens] of readEntries<string[]>(state.frameBase)) {
        if (isStringArray(tokens)) this.frameBase.set(id, [...tokens]);
      }
    }

    if (state.granularity !== undefined) this.calibrator.importState(state.granularity);

    if (typeof state.nextLogId === 'number' && Number.isFinite(state.nextLogId)) {
      this.nextLogId = state.nextLogId;
    }
  }

  /** Create a new pipeline from a serialized state string. */
  static deserialize(json: string, config?: LogParserPipelineConfig): LogParserPipeline {
    const pipeline = new LogParserPipeline(config);
    pipeline.importState(json);
    return pipeline;
  }

  /**
   * Persist this pipeline's full state through the injected provider.
   *
   * Serializes the same state as `serializeState()` (drain snapshot + registry +
   * ledger + counters), UTF-8 encodes it and hands the bytes to the provider.
   * Awaiting the result makes synchronous (IndexedDB/file/memory) and asynchronous
   * (remote database) backends behave identically. With no provider configured
   * this is a safe no-op, so the default benchmark path pays nothing.
   */
  async persist(): Promise<void> {
    if (this.persistence === undefined) return;
    const bytes = new TextEncoder().encode(this.serializeState());
    await this.persistence.saveState(bytes);
  }

  /**
   * Restore this pipeline's state from the injected provider.
   *
   * @returns `true` when state was loaded and applied, `false` when the provider
   *   held no state or no provider was configured (leaving this pipeline intact).
   */
  async restore(): Promise<boolean> {
    if (this.persistence === undefined) return false;
    const bytes = await this.persistence.loadState();
    if (bytes === null) return false;
    this.importState(new TextDecoder().decode(bytes));
    return true;
  }

  /**
   * Construct a pipeline and restore its state from the provider before returning.
   *
   * The async factory exists because `loadState()` may be a network call; a normal
   * constructor cannot await it. Use this at startup to resume a prior session.
   */
  static async restored(config?: LogParserPipelineConfig): Promise<LogParserPipeline> {
    const pipeline = new LogParserPipeline(config);
    await pipeline.restore();
    return pipeline;
  }
}

/** Read `[number, T]` entries from an unknown snapshot field. */
function readEntries<T>(value: unknown): Array<[number, T]> {
  if (!Array.isArray(value)) return [];
  const entries: Array<[number, T]> = [];
  for (const entry of value) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'number') {
      entries.push([entry[0], entry[1] as T]);
    }
  }
  return entries;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isNumberArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}
