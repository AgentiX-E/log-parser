#!/usr/bin/env python3
"""Independent recomputation of the published metrics with the official TA-Eval-Rep code.

Why this exists
---------------
Our metrics are implemented in TypeScript and validated against a clean-room
Python transcription on golden fixtures. That catches semantic drift, but it
cannot rule out a shared misreading of the official evaluator. This script
downloads the official Loghub-2.0 evaluator at a pinned commit and scores the
same per-line predictions exported by ``benchmark/export-predictions.ts``, then
compares every per-corpus metric and the macro averages with the deterministic
artefact.

The official files are downloaded into a cache directory at run time and are
never committed: upstream is GPL-3.0 licensed and this repository is not.

Usage
-----
    python3 benchmark/validation/official_recompute.py \\
        --predictions benchmark/results/predictions.json \\
        --deterministic benchmark/results/deterministic.json \\
        --out benchmark/results/official-recompute.json
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import sys
import urllib.request
from pathlib import Path
from typing import Dict, List

REPOSITORY = "logpai/loghub-2.0"
PINNED_COMMIT = "ac4aad2ea86f561e5a0acbc6587fa28b487259f9"
RAW_URL = "https://raw.githubusercontent.com/{repository}/{commit}/{path}"
OFFICIAL_FILES = (
    "benchmark/logparser/utils/evaluator.py",
    "benchmark/evaluation/utils/PA_calculator.py",
    "benchmark/evaluation/utils/template_level_analysis.py",
    "benchmark/evaluation/utils/common.py",
)
SHARED_14_EXCLUDED = frozenset({"Android", "Windows"})


def fetch_official(cache_dir: Path, commit: str = PINNED_COMMIT) -> Path:
    """Download the pinned official evaluator files into the cache and return the repo root."""
    root = cache_dir / "taevalrep-official" / commit
    for relative in OFFICIAL_FILES:
        destination = root / relative
        if destination.exists():
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        url = RAW_URL.format(repository=REPOSITORY, commit=commit, path=relative)
        with urllib.request.urlopen(url, timeout=60) as response:
            destination.write_bytes(response.read())
    return root


def load_official(root: Path):
    """Import the official metric functions from the downloaded tree."""
    benchmark_dir = str(root / "benchmark")
    if benchmark_dir not in sys.path:
        sys.path.insert(0, benchmark_dir)
    from evaluation.utils.PA_calculator import calculate_parsing_accuracy
    from evaluation.utils.template_level_analysis import evaluate_template_level
    from logparser.utils.evaluator import get_accuracy

    return get_accuracy, calculate_parsing_accuracy, evaluate_template_level


def score_corpus(official, dataset: str, lines: List[str], oracle: List[str], parsed: List[str]) -> Dict[str, float]:
    """Score one corpus with the official functions, silencing their progress prints."""
    import pandas as pd

    get_accuracy, calculate_parsing_accuracy, evaluate_template_level = official
    df_groundtruth = pd.DataFrame({"Content": lines, "EventTemplate": oracle})
    df_parsed = pd.DataFrame({"Content": lines, "EventTemplate": parsed})
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        ga, fga = get_accuracy(df_groundtruth["EventTemplate"], df_parsed["EventTemplate"])
        pa = calculate_parsing_accuracy(df_groundtruth, df_parsed)
        _identified, _groundtruth, fta, pta, rta = evaluate_template_level(
            dataset, df_groundtruth, df_parsed
        )
    return {
        "ga": float(ga),
        "fga": float(fga),
        "pa": float(pa),
        "pta": float(pta),
        "rta": float(rta),
        "fta": float(fta),
    }


def macro(rows: List[Dict[str, float]], keys: List[str], metric: str) -> float:
    """Arithmetic mean of one metric over the named datasets."""
    if not keys:
        raise ValueError("macro over zero corpora")
    total = 0.0
    for dataset in keys:
        total += rows[dataset][metric]
    return total / len(keys)


def parse_args(argv: List[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--predictions", default="benchmark/results/predictions.json")
    parser.add_argument("--deterministic", default="benchmark/results/deterministic.json")
    parser.add_argument("--label", default="log-parser (Drain only)")
    parser.add_argument("--cache", default=".cache")
    parser.add_argument("--commit", default=PINNED_COMMIT)
    parser.add_argument("--tolerance", type=float, default=1e-6)
    parser.add_argument("--out", default="benchmark/results/official-recompute.json")
    return parser.parse_args(argv)


def main(argv: List[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    predictions = json.loads(Path(args.predictions).read_text(encoding="utf-8"))
    deterministic = json.loads(Path(args.deterministic).read_text(encoding="utf-8"))
    system = next(
        (candidate for candidate in deterministic["systems"] if candidate["label"] == args.label),
        None,
    )
    if system is None:
        raise SystemExit(f'system label "{args.label}" not found in {args.deterministic}')
    expected = {row["dataset"]: row["metrics"] for row in system["datasets"]}

    root = fetch_official(Path(args.cache), args.commit)
    official = load_official(root)

    official_rows: Dict[str, Dict[str, float]] = {}
    corpus_reports = []
    max_difference = 0.0
    for corpus in predictions["corpora"]:
        dataset = corpus["dataset"]
        if dataset not in expected:
            raise SystemExit(f"prediction export contains unknown dataset {dataset}")
        measured = score_corpus(
            official, dataset, corpus["lines"], corpus["oracle"], corpus["parsed"]
        )
        official_rows[dataset] = measured
        difference = max(abs(measured[key] - expected[dataset][key]) for key in ("ga", "pa", "fta"))
        max_difference = max(max_difference, difference)
        corpus_reports.append(
            {
                "dataset": dataset,
                "official": {key: measured[key] for key in ("ga", "pa", "fta")},
                "deterministic": {
                    key: expected[dataset][key] for key in ("ga", "pa", "fta")
                },
                "maxAbsDiff": difference,
            }
        )

    predicted_datasets = [corpus["dataset"] for corpus in predictions["corpora"]]
    missing = sorted(set(expected) - set(predicted_datasets))
    if missing:
        raise SystemExit(f"prediction export is missing corpora: {', '.join(missing)}")

    keys16 = sorted(predicted_datasets)
    keys14 = sorted(name for name in keys16 if name not in SHARED_14_EXCLUDED)
    expected_rows = {name: expected[name] for name in predicted_datasets}

    macro16_official = {key: macro(official_rows, keys16, key) for key in ("ga", "pa", "fta")}
    macro16_deterministic = {key: macro(expected_rows, keys16, key) for key in ("ga", "pa", "fta")}
    macro14_official = {key: macro(official_rows, keys14, key) for key in ("ga", "pa", "fta")}
    macro14_deterministic = {key: macro(expected_rows, keys14, key) for key in ("ga", "pa", "fta")}

    macro_diff = max(
        max(abs(macro16_official[key] - macro16_deterministic[key]) for key in ("ga", "pa", "fta")),
        max(abs(macro16_official[key] - system["macro"][key]) for key in ("ga", "pa", "fta")),
        max(abs(macro14_official[key] - macro14_deterministic[key]) for key in ("ga", "pa", "fta")),
    )
    max_difference = max(max_difference, macro_diff)
    passed = max_difference <= args.tolerance

    report = {
        "official": {
            "repository": f"https://github.com/{REPOSITORY}",
            "commit": args.commit,
            "files": list(OFFICIAL_FILES),
            "license": "GPL-3.0 (downloaded at run time, not vendored)",
        },
        "deterministicArtefact": args.deterministic,
        "predictions": args.predictions,
        "label": args.label,
        "tolerance": args.tolerance,
        "maxAbsDiff": max_difference,
        "passed": passed,
        "corpora": corpus_reports,
        "macro16": {
            "official": macro16_official,
            "deterministic": macro16_deterministic,
        },
        "macro14": {
            "official": macro14_official,
            "deterministic": macro14_deterministic,
        },
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print(
        f"official TA-Eval-Rep ({args.commit[:7]}): {len(corpus_reports)} corpora, "
        f"max abs diff {max_difference:.3e} (tolerance {args.tolerance:.0e}) -> "
        f"{'PASS' if passed else 'FAIL'}"
    )
    print(
        "  16-corpus macro: "
        + " / ".join(
            f"{key.upper()} {macro16_official[key] * 100:.2f}%" for key in ("ga", "pa", "fta")
        )
        + " | 14-corpus macro: "
        + " / ".join(
            f"{key.upper()} {macro14_official[key] * 100:.2f}%" for key in ("ga", "pa", "fta")
        )
    )
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
