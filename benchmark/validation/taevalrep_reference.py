#!/usr/bin/env python3
"""
Reference implementation of the TA-Eval-Rep metric suite.

This module is a *direct* transcription of the authoritative evaluator used by
Loghub-2.0 (ISSTA 2024) and by every recent log-parsing SOTA paper:

  - GA / FGA  : loghub-2.0/benchmark/logparser/utils/evaluator.py  (get_accuracy)
  - PTA/RTA/FTA: loghub-2.0/benchmark/evaluation/utils/template_level_analysis.py
  - PA        : loghub-2.0/benchmark/evaluation/utils/PA_calculator.py

It exists for one purpose: to act as a differential oracle for the TypeScript
implementation in packages/log-parser-core/src/evaluation/templateMetrics.ts.
`generate_golden.py` uses it to emit tests/fixtures/taevalrep-golden.json, so CI
can validate the TS port without requiring Python.

License note: the upstream files are GPL-3.0 (University of Luxembourg). Only the
metric *semantics* are reproduced here; this file is a clean-room re-implementation
written for validation, not a copy of upstream source.
"""

from __future__ import annotations

import json
import random
import sys
from collections import Counter, defaultdict
from typing import Dict, List, Sequence, Tuple


def compute_ga_fga(gt: Sequence[str], parsed: Sequence[str]) -> Tuple[float, float, int, int]:
    """GA / FGA exactly as TA-Eval-Rep get_accuracy().

    For every ground-truth template group:
      * the group must map to exactly one parsed template, and
      * that parsed template must be used by exactly len(group) lines overall.
    Only then are the group's lines counted as accurately grouped and the
    template counted as an accurate template.
    """
    n = len(gt)
    if n == 0:
        return 0.0, 0.0, 0, 0

    gt_groups: Dict[str, List[int]] = defaultdict(list)
    for idx, tpl in enumerate(gt):
        gt_groups[tpl].append(idx)

    parsed_counts = Counter(parsed)

    accurate_events = 0
    accurate_templates = 0
    for gt_tpl, indices in gt_groups.items():
        parsed_for_group = Counter(parsed[i] for i in indices)
        if len(parsed_for_group) == 1:
            (parsed_tpl, _occurrences) = next(iter(parsed_for_group.items()))
            if len(indices) == parsed_counts[parsed_tpl]:
                accurate_events += len(indices)
                accurate_templates += 1

    ga = accurate_events / n
    n_parsed_templates = len(parsed_counts)
    n_gt_templates = len(gt_groups)
    pga = accurate_templates / n_parsed_templates if n_parsed_templates else 0.0
    rga = accurate_templates / n_gt_templates if n_gt_templates else 0.0
    fga = 0.0
    if pga != 0.0 or rga != 0.0:
        fga = 2 * (pga * rga) / (pga + rga)
    return ga, fga, accurate_events, accurate_templates


def compute_pta_rta_fta(gt: Sequence[str], parsed: Sequence[str]) -> Tuple[float, float, float, int]:
    """PTA / RTA / FTA exactly as TA-Eval-Rep evaluate_template_level()."""
    if len(gt) == 0:
        return 0.0, 0.0, 0.0, 0

    parsed_groups: Dict[str, List[int]] = defaultdict(list)
    for idx, tpl in enumerate(parsed):
        parsed_groups[tpl].append(idx)

    correct = 0
    for parsed_tpl, indices in parsed_groups.items():
        corr_oracle = {gt[i] for i in indices}
        if corr_oracle == {parsed_tpl}:
            correct += 1

    n_parsed_templates = len(parsed_groups)
    n_gt_templates = len(set(gt))
    pta = correct / n_parsed_templates if n_parsed_templates else 0.0
    rta = correct / n_gt_templates if n_gt_templates else 0.0
    fta = 0.0
    if pta != 0.0 or rta != 0.0:
        fta = 2 * (pta * rta) / (pta + rta)
    return pta, rta, fta, correct


def compute_pa(gt: Sequence[str], parsed: Sequence[str]) -> float:
    """PA exactly as TA-Eval-Rep calculate_parsing_accuracy(): exact string equality."""
    if len(gt) == 0:
        return 0.0
    correct = sum(1 for a, b in zip(gt, parsed) if a == b)
    return correct / len(gt)


def evaluate_case(gt: Sequence[str], parsed: Sequence[str]) -> dict:
    ga, fga, accurate_events, accurate_templates = compute_ga_fga(gt, parsed)
    pta, rta, fta, correct_templates = compute_pta_rta_fta(gt, parsed)
    pa = compute_pa(gt, parsed)
    return {
        "ga": round(ga, 10),
        "fga": round(fga, 10),
        "pa": round(pa, 10),
        "pta": round(pta, 10),
        "rta": round(rta, 10),
        "fta": round(fta, 10),
        "accurateEvents": accurate_events,
        "accurateTemplates": accurate_templates,
        "correctParsedTemplates": correct_templates,
        "totalLines": len(gt),
        "gtTemplates": len(set(gt)),
        "parsedTemplates": len(set(parsed)),
    }


def _random_case(rng: random.Random, n_lines: int, n_templates: int, noise: float) -> Tuple[List[str], List[str]]:
    templates = [f"T{i} <*> token{i} <*>" for i in range(n_templates)]
    gt = [rng.choice(templates) for _ in range(n_lines)]
    parsed = []
    for tpl in gt:
        roll = rng.random()
        if roll < noise:
            # Over-split: a per-line variant of the correct template
            parsed.append(tpl + f" extra{rng.randrange(3)}")
        elif roll < 2 * noise:
            # Under-merge: collapse to a smaller template pool
            parsed.append("MERGED <*>")
        elif roll < 3 * noise:
            # Off-by-one placeholder granularity
            parsed.append(tpl.replace("<*> token", "token"))
        else:
            parsed.append(tpl)
    return gt, parsed


def main() -> int:
    rng = random.Random(20261212)
    cases = []

    # Deterministic edge cases first
    fixed = [
        ([], []),
        (["A <*>"], ["A <*>"]),
        (["A <*>", "A <*>"], ["A <*>", "A <*>"]),
        (["A <*>", "A <*>"], ["A <*>", "B <*>"]),
        # shared parsed template across two GT groups -> not accurate for either
        (["A <*>", "B <*>", "B <*>"], ["X", "X", "X"]),
        # GT group maps to one parsed template, but that template is used elsewhere
        (["A <*>", "A <*>", "B <*>"], ["P", "P", "P"]),
        # perfect grouping, wrong template text
        (["A <*>", "A <*>"], ["A 1", "A 1"]),
        # single line, distinct
        (["A"], ["B"]),
    ]
    for gt, parsed in fixed:
        cases.append({"name": f"fixed-{len(cases)}", "gt": gt, "parsed": parsed, "expected": evaluate_case(gt, parsed)})

    for i in range(40):
        n_lines = rng.choice([1, 2, 3, 5, 10, 50, 200])
        n_templates = rng.randint(1, max(1, min(8, n_lines)))
        noise = rng.choice([0.0, 0.05, 0.15, 0.3, 0.5])
        gt, parsed = _random_case(rng, n_lines, n_templates, noise)
        cases.append(
            {
                "name": f"random-{i}",
                "gt": gt,
                "parsed": parsed,
                "expected": evaluate_case(gt, parsed),
            }
        )

    payload = {"generator": "benchmark/validation/taevalrep_reference.py", "version": 1, "cases": cases}
    out = sys.argv[1] if len(sys.argv) > 1 else "taevalrep-golden.json"
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, sort_keys=True)
        fh.write("\n")
    print(f"wrote {len(cases)} cases to {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
