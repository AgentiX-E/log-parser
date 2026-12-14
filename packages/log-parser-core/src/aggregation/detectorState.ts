/**
 * The on-disk shape of the aggregation detectors.
 *
 * A detector that cannot survive a restart reports nothing for as long as its
 * warm-up takes, which is the difference between a demo and a deployment. The
 * format is therefore a decision, not an accident: it is versioned, it names the
 * detector that wrote it, and it is read through validators that refuse a body
 * they cannot trust rather than resurrecting half of it.
 *
 * What is *not* in a snapshot, deliberately: `alpha`, the thresholds, the
 * warm-up length. Those are policy, and a restart that changes them is a
 * deliberate change. What is in a snapshot is state, including anything that
 * changes the *meaning* of a row — which is why the novelty detector's `scope`
 * is written down: rows keyed by template and rows keyed by signature are not
 * the same memory, and reading one as the other would be silently wrong.
 *
 * Errors name the field. A refusal that says "invalid snapshot" tells an
 * operator nothing at 3 a.m.
 */

/** Version this build writes and the only one it reads. */
export const DETECTOR_STATE_VERSION = 1;

/** Which detector a snapshot belongs to. */
export type DetectorName = 'baseline' | 'novelty';

/** One learned baseline, as it appears on disk. */
export interface BaselineStateRow {
  readonly signature: string;
  readonly template: string;
  readonly mean: number;
  readonly variance: number;
  readonly observations: number;
}

/** Serialized state of {@link BaselineAnomalyDetector}. */
export interface BaselineState {
  readonly version: 1;
  readonly detector: 'baseline';
  /** Windows the detector has observed; the warm-up clock. */
  readonly windowsObserved: number;
  /** Ordered least recently observed first, which is the eviction order. */
  readonly baselines: readonly BaselineStateRow[];
}

/** One remembered event type, as it appears on disk. */
export interface NoveltyStateRow {
  readonly key: string;
  readonly template: string;
  /** Window index the type was last seen in. */
  readonly lastIndex: number;
}

/** Serialized state of {@link NoveltyDetector}. */
export interface NoveltyState {
  readonly version: 1;
  readonly detector: 'novelty';
  /** Which key the rows are: templates or signatures. */
  readonly scope: 'template' | 'signature';
  /** Newest window index observed; the ageing clock. */
  readonly windowIndex: number;
  readonly windowsObserved: number;
  readonly seen: readonly NoveltyStateRow[];
}

/** Read a value that has to be a plain object. */
export function readRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Read and check the format version. */
export function readVersion(record: Record<string, unknown>): void {
  if (record['version'] !== DETECTOR_STATE_VERSION) {
    throw new TypeError(
      `unsupported snapshot version ${JSON.stringify(record['version'])}: this build reads ${DETECTOR_STATE_VERSION}`,
    );
  }
}

/** Read and check which detector wrote the snapshot. */
export function readDetector(record: Record<string, unknown>, expected: DetectorName): void {
  if (record['detector'] !== expected) {
    throw new TypeError(
      `snapshot belongs to the ${JSON.stringify(record['detector'])} detector, not ${expected}`,
    );
  }
}

/** Read a non-empty string. */
export function readString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${path} must be a non-empty string`);
  }
  return value;
}

/** Read a finite number. */
export function readFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${path} must be a finite number`);
  }
  return value;
}

/** Read an integer no smaller than `min`. */
export function readInteger(value: unknown, path: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${path} must be an integer`);
  }
  if (value < min) throw new RangeError(`${path} must be at least ${min}`);
  return value;
}

/** Read an array of objects, each with its index in the message path. */
export function readRows(value: unknown, path: string): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array`);
  return value.map((row, index) => readRecord(row, `${path}[${index}]`));
}

/** Refuse a snapshot wider than the detector is allowed to hold. */
export function readWithinBound(
  length: number,
  bound: number,
  boundName: string,
  what: string,
): void {
  if (length > bound) {
    throw new RangeError(`snapshot holds ${length} ${what} but ${boundName} is ${bound}`);
  }
}
