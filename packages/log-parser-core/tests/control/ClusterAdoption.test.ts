/**
 * Per-cluster adoption — the rule that keeps a model answer from collapsing
 * events it does not describe.
 *
 * Every case here is derived from the first hybrid readback, where whole-partition
 * adoption cost 14.4pp on HDFS: the model is asked to answer for a *partition*,
 * but a partition is a similarity guess, and two clusters in one partition are not
 * necessarily one event.
 */
import { describe, it, expect } from 'vitest';
import { selectAdoptionTargets } from '../../src/control/ClusterAdoption.js';

const evidence = [
  { clusterId: 1, members: ['disk read 10 bytes', 'disk read 20 bytes'] },
  { clusterId: 2, members: ['disk wrote 10 bytes'] },
];

describe('selectAdoptionTargets', () => {
  it('adopts a cluster whose every member the template accounts for', () => {
    expect(selectAdoptionTargets('disk read <*> bytes', evidence)).toEqual([1]);
  });

  it('refuses a cluster with one member outside the template', () => {
    expect(selectAdoptionTargets('disk read <*> bytes', evidence)).not.toContain(2);
  });

  it('adopts every cluster a general template genuinely covers', () => {
    expect(selectAdoptionTargets('disk <*> <*> bytes', evidence)).toEqual([1, 2]);
  });

  it('refuses a cluster with no recorded evidence', () => {
    expect(selectAdoptionTargets('disk <*> <*> bytes', [{ clusterId: 3, members: [] }])).toEqual(
      [],
    );
  });

  it('respects placeholder types', () => {
    const isolated = [{ clusterId: 7, members: ['from 10.0.0.1 port 80'] }];
    expect(selectAdoptionTargets('from <IP> port <NUM>', isolated)).toEqual([7]);
    expect(selectAdoptionTargets('from <*> port <*>', isolated)).toEqual([7]);
    expect(selectAdoptionTargets('to <IP> port <NUM>', isolated)).toEqual([]);
  });

  it('anchors the match, so a template cannot adopt on a prefix', () => {
    const prefixOnly = [{ clusterId: 9, members: ['alpha beta gamma'] }];
    expect(selectAdoptionTargets('alpha beta', prefixOnly)).toEqual([]);
  });

  it('never adopts from an empty or whitespace template', () => {
    expect(selectAdoptionTargets('', evidence)).toEqual([]);
    expect(selectAdoptionTargets('   ', evidence)).toEqual([]);
  });

  it('preserves input order when several clusters qualify', () => {
    const ordered = [
      { clusterId: 5, members: ['a b'] },
      { clusterId: 4, members: ['a b'] },
    ];
    expect(selectAdoptionTargets('a b', ordered)).toEqual([5, 4]);
  });
});
