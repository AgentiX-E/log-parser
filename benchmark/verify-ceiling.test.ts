import { describe, expect, it } from 'vitest';

import { compareCeiling, describeCeiling, type CeilingArtefact } from './verify-ceiling.js';

/**
 * The ceiling gate: an answer that is right by construction may not score below no
 * answer at all. These tests pin the two ways the comparison can be read — the macro
 * average and the per-corpus rows — because the defect the gate exists for was
 * visible in both and hidden by neither.
 */

function row(
  system: string,
  macro: { fta: number; ga?: number; pa?: number },
  datasets: ReadonlyArray<[string, number]>,
): CeilingArtefact['systems'][number] {
  return {
    system,
    macro: { fta: macro.fta, ga: macro.ga ?? 1, pa: macro.pa ?? 1 },
    datasets: datasets.map(([dataset, fta]) => ({ dataset, metrics: { fta } })),
  };
}

function artefact(engine: number, oracle: number, perCorpus?: [number, number][]): CeilingArtefact {
  const rows: [string, number][] = ['A', 'B'].map((dataset, index) => [
    dataset,
    perCorpus?.[index]?.[0] ?? engine,
  ]);
  const ceilingRows: [string, number][] = ['A', 'B'].map((dataset, index) => [
    dataset,
    perCorpus?.[index]?.[1] ?? oracle,
  ]);
  return {
    systems: [
      row('engine', { fta: engine }, rows),
      row('engine+oracle', { fta: oracle }, ceilingRows),
    ],
  };
}

describe('compareCeiling', () => {
  it('passes when a perfect answer scores at least what the engine scores', () => {
    const verdict = compareCeiling(artefact(0.81, 0.89));
    expect(verdict.failures).toEqual([]);
    expect(verdict.deltaPp).toBeCloseTo(8, 6);
  });

  it('passes when the ceiling equals the engine exactly', () => {
    // Equality is the honest outcome on a corpus the engine already parses
    // perfectly; requiring an improvement would fail every run.
    expect(compareCeiling(artefact(0.81, 0.81)).failures).toEqual([]);
  });

  it('fails when the ceiling is below the engine in the macro average', () => {
    const verdict = compareCeiling(artefact(0.81, 0.65));
    expect(verdict.failures[0]).toMatch(/macro FTA ceiling 65\.00% is below the engine's 81\.00%/);
  });

  it('fails on one corpus even when the average is above the engine', () => {
    // The defect this gate exists for: HDFS went from 100% to 43% while the macro
    // average was carried by the other corpora. An average-only gate passes this.
    const verdict = compareCeiling(
      artefact(0.615, 0.65, [
        [0.43, 0.4],
        [0.8, 0.9],
      ]),
    );
    expect(verdict.deltaPp).toBeGreaterThan(0);
    expect(verdict.failures).toHaveLength(1);
    expect(verdict.failures[0]).toMatch(/A: FTA ceiling 40\.00% is below the engine's 43\.00%/);
  });

  it('fails when a perfect answer parses worse than the engine on one corpus', () => {
    // HPC and Android, before the adoption gate was narrowed: FTA rose while PA fell,
    // because a broad answer replaced a narrower event. An FTA-only gate passed both.
    const verdict = compareCeiling({
      systems: [
        {
          system: 'engine',
          macro: { fta: 0.81, ga: 0.96, pa: 0.9 },
          datasets: [{ dataset: 'HPC', metrics: { fta: 0.787, ga: 0.95, pa: 0.945 } }],
        },
        {
          system: 'engine+oracle',
          macro: { fta: 0.894, ga: 0.97, pa: 0.913 },
          datasets: [{ dataset: 'HPC', metrics: { fta: 0.817, ga: 0.95, pa: 0.908 } }],
        },
      ],
    });
    expect(verdict.failures).toHaveLength(1);
    expect(verdict.failures[0]).toBe("HPC: PA ceiling 90.80% is below the engine's 94.50%");
  });

  it('fails when another metric is below in the macro average', () => {
    const verdict = compareCeiling({
      systems: [
        {
          system: 'engine',
          macro: { fta: 0.81, ga: 0.963, pa: 0.902 },
          datasets: [{ dataset: 'A', metrics: { fta: 0.81, ga: 0.963, pa: 0.902 } }],
        },
        {
          system: 'engine+oracle',
          macro: { fta: 0.89, ga: 0.96, pa: 0.93 },
          datasets: [{ dataset: 'A', metrics: { fta: 0.89, ga: 0.96, pa: 0.93 } }],
        },
      ],
    });
    // Both levels are named: the average says "the path lost grouping", the row says
    // which corpus to open.
    expect(verdict.failures).toEqual([
      "macro GA ceiling 96.00% is below the engine's 96.30%",
      "A: GA ceiling 96.00% is below the engine's 96.30%",
    ]);
  });

  it('compares a metric only when both rows carry it', () => {
    // Fixtures written before the gate read five metrics carry FTA alone; the gate
    // must not invent a failure out of a missing number.
    const verdict = compareCeiling({
      systems: [
        {
          system: 'engine',
          macro: { fta: 0.8 },
          datasets: [{ dataset: 'A', metrics: { fta: 0.8 } }],
        },
        {
          system: 'engine+oracle',
          macro: { fta: 0.9 },
          datasets: [{ dataset: 'A', metrics: { fta: 0.9 } }],
        },
      ],
    });
    expect(verdict.failures).toEqual([]);
  });

  it('names a corpus the engine row does not carry', () => {
    const broken: CeilingArtefact = {
      systems: [
        row('engine', { fta: 0.8 }, [['A', 0.8]]),
        row('engine+oracle', { fta: 0.9 }, [
          ['A', 0.9],
          ['B', 0.9],
        ]),
      ],
    };
    expect(compareCeiling(broken).failures).toEqual([
      'B: engine row is missing, so the ceiling cannot be compared',
    ]);
  });

  it('refuses an artefact that does not carry both systems', () => {
    expect(() => compareCeiling({ systems: [row('engine', { fta: 0.8 }, [])] })).toThrow(
      /must carry both "engine" and "engine\+oracle"/,
    );
  });
});

describe('describeCeiling', () => {
  it('writes the three macro metrics and a signed delta', () => {
    const verdict = compareCeiling(artefact(0.814395, 0.890414));
    const line = describeCeiling(verdict);
    expect(line).toContain('oracle FTA 89.04% vs engine 81.44%');
    expect(line).toContain('(+7.60pp)');
  });

  it('writes a negative delta without a plus sign', () => {
    expect(describeCeiling(compareCeiling(artefact(0.81, 0.64)))).toContain('(-17.00pp)');
  });
});
