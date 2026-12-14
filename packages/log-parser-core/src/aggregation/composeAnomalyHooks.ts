/**
 * One hook, several mechanisms.
 *
 * `LogAggregationEngine` takes a single `AnomalyHook`, because a snapshot has a
 * single `anomalies` array — a consumer should read one channel, not poll three.
 * But deviation and novelty are different mechanisms with different state, and
 * folding them into one class would put two memories behind one name. So they
 * stay separate detectors and this function fans a window out to all of them.
 *
 * Hooks run in the order given, and their signals are returned in that order;
 * the composition does not sort. A deviation is measured in standard deviations
 * and a novelty in events, and pretending those are comparable magnitudes is how
 * a chart ends up ranking a first sighting against a spike.
 */

import type { AggregationSignal, AnomalyHook } from './types';

/** Run every hook on each window, in the order given. */
export function composeAnomalyHooks(...hooks: readonly AnomalyHook[]): AnomalyHook {
  if (hooks.length === 0) {
    throw new TypeError('composeAnomalyHooks needs at least one hook');
  }
  for (const [index, hook] of hooks.entries()) {
    if (typeof hook?.observe !== 'function') {
      throw new TypeError(`composeAnomalyHooks: argument ${index} has no observe() method`);
    }
  }

  return {
    observe(snapshot) {
      const signals: AggregationSignal[] = [];
      for (const hook of hooks) signals.push(...hook.observe(snapshot));
      return signals;
    },
  };
}
