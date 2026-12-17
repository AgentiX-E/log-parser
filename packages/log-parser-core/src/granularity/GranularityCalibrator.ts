import type { GranularityPreference, GranularityConfig } from './GranularityDistance.js';

const CALIBRATION_THRESHOLD = 32;

/**
 * Human-in-the-Loop granularity calibrator.
 *
 * Collects user-annotated log-template pairs. After 32 samples,
 * automatically learns the user's granularity preference by analyzing
 * variable density in the provided templates.
 *
 * Based on the HITL concept from LogParser-LLM (KDD 2024).
 */
export class GranularityCalibrator {
  private readonly samples: Array<{
    readonly log: string;
    readonly expectedTemplate: string;
  }> = [];
  private learnedConfig: GranularityConfig | null = null;

  addSample(log: string, expectedTemplate: string): void {
    this.samples.push({ log, expectedTemplate });
    if (this.samples.length >= CALIBRATION_THRESHOLD) {
      this.calibrate();
    }
  }

  get config(): GranularityConfig | null {
    return this.learnedConfig;
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  get isCalibrated(): boolean {
    return this.learnedConfig !== null;
  }

  reset(): void {
    this.samples.length = 0;
    this.learnedConfig = null;
  }

  /** Calibration samples and learned preference as plain JSON. */
  exportState(): {
    readonly samples: ReadonlyArray<{ readonly log: string; readonly expectedTemplate: string }>;
    readonly learnedConfig: GranularityConfig | null;
  } {
    return {
      samples: this.samples.map((sample) => ({ ...sample })),
      learnedConfig: this.learnedConfig === null ? null : { ...this.learnedConfig },
    };
  }

  /** Restore calibration state from {@link exportState}; malformed input is ignored. */
  importState(value: unknown): void {
    if (typeof value !== 'object' || value === null) return;
    const state = value as { samples?: unknown; learnedConfig?: unknown };
    if (Array.isArray(state.samples)) {
      const valid = state.samples.every(
        (sample) =>
          typeof sample === 'object' &&
          sample !== null &&
          typeof (sample as { log?: unknown }).log === 'string' &&
          typeof (sample as { expectedTemplate?: unknown }).expectedTemplate === 'string',
      );
      if (valid) {
        this.samples.length = 0;
        for (const sample of state.samples as Array<{ log: string; expectedTemplate: string }>) {
          this.samples.push({ log: sample.log, expectedTemplate: sample.expectedTemplate });
        }
      }
    }
    const learned = state.learnedConfig;
    if (learned === null) {
      this.learnedConfig = null;
      return;
    }
    const parsed = readLearnedConfig(learned);
    if (parsed !== undefined) this.learnedConfig = parsed;
  }

  private calibrate(): void {
    let fineCount = 0;
    let coarseCount = 0;

    for (const { expectedTemplate } of this.samples) {
      const tokens = expectedTemplate.split(/\s+/).filter(Boolean);
      const varCount = tokens.filter((t) => t === '<*>').length;
      const varRatio = tokens.length > 0 ? varCount / tokens.length : 0;

      if (varRatio > 0.5) fineCount++;
      else if (varRatio < 0.2) coarseCount++;
    }

    const preference: GranularityPreference =
      fineCount > coarseCount * 2 ? 'fine' : coarseCount > fineCount * 2 ? 'coarse' : 'balanced';

    this.learnedConfig = { preference };
  }
}

/**
 * Read a persisted learned config, or `undefined` when the value is malformed.
 *
 * A config that carries `customPenalties` feeds straight back into
 * {@link GranularityDistance}; a map with a non-numeric or out-of-range entry is
 * refused as a whole rather than half-accepted, because a partially restored map
 * would silently change distances it did not describe.
 */
function readLearnedConfig(value: unknown): GranularityConfig | undefined | null {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as { preference?: unknown; customPenalties?: unknown };
  const preference = candidate.preference;
  if (preference !== 'fine' && preference !== 'coarse' && preference !== 'balanced') {
    return undefined;
  }
  if (candidate.customPenalties === undefined) return { preference };
  const raw = candidate.customPenalties;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const penalties: Record<string, number> = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || entry > 1) {
      return undefined;
    }
    penalties[key] = entry;
  }
  return { preference, customPenalties: penalties };
}
