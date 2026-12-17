#!/usr/bin/env python3
"""Independent re-run of the official Loghub-2.0 Python Drain baseline.

Why this exists
---------------
Our engine is validated against official TA-Eval-Rep, and our TypeScript Drain
baseline is tested against golden fixtures, but neither proves that the
published ``Drain`` reference row can be reproduced from its own code. This
script downloads the official Loghub-2.0 Drain implementation, its per-corpus
benchmark settings (depth, similarity threshold, preprocessing regexes), and
the official TA-Eval-Rep evaluator at the same pinned commit, runs the parser on
the same 2,000-line corrected annotation corpora this harness scores, and writes
the per-corpus and macro results. It also compares each cell with the official
RQ2 effectiveness table at the same commit and records every difference instead
of masking it.

The downloaded files live in a cache directory at run time and are never
committed: the official Drain file carries an MIT header while the surrounding
loghub-2.0 repository is GPL-3.0 licensed.

Usage
-----
    python3 benchmark/validation/official_drain_recompute.py \\
        --out benchmark/results/official-drain.json
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import csv
import importlib.util
import io
import json
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

REPOSITORY = "logpai/loghub-2.0"
PINNED_COMMIT = "ac4aad2ea86f561e5a0acbc6587fa28b487259f9"
RAW_URL = "https://raw.githubusercontent.com/{repository}/{commit}/{path}"
DRAIN_FILE = "benchmark/logparser/Drain/Drain.py"
SETTINGS_FILE = "benchmark/old_benchmark/Drain_benchmark.py"
RQ2_FILE = "RQs_experiments/RQ2/effectiveness_results.csv"

# Two decimals in the published table round to a half-unit of the third decimal,
# so a difference of at most 0.001 is rounding, not a disagreement.
PUBLISHED_TOLERANCE = 0.001


def fetch_file(relative: str, cache_dir: Path, commit: str = PINNED_COMMIT) -> Path:
    """Download one pinned file into the cache and return its local path."""
    destination = cache_dir / "official-drain" / commit / relative
    if destination.exists():
        return destination
    destination.parent.mkdir(parents=True, exist_ok=True)
    url = RAW_URL.format(repository=REPOSITORY, commit=commit, path=relative)
    with urllib.request.urlopen(url, timeout=60) as response:
        destination.write_bytes(response.read())
    return destination


def load_drain(source: Path):
    """Import the official Drain module from its downloaded path."""
    spec = importlib.util.spec_from_file_location("official_drain", source)
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot import {source}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_settings(source: Path) -> Dict[str, Dict[str, Any]]:
    """Read ``benchmark_settings`` from the official benchmark file without executing it."""
    tree = ast.parse(source.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "benchmark_settings"
            for target in node.targets
        ):
            settings = ast.literal_eval(node.value)
            if not isinstance(settings, dict) or not settings:
                raise SystemExit(f"benchmark_settings in {source} is empty")
            return settings
    raise SystemExit(f"benchmark_settings not found in {source}")


def corpus_csv(cache_dir: Path, dataset: str) -> Path:
    """Locate the cached annotation CSV for one corpus."""
    for annotation in ("loghub-2.0-corrected", "loghub-1.0"):
        candidate = cache_dir / "loghub" / f"{dataset}.{annotation}.csv"
        if candidate.exists():
            return candidate
    raise SystemExit(
        f"missing cached corpus for {dataset} under {cache_dir / 'loghub'}; run pnpm benchmark first"
    )


def run_drain(
    drain,
    setting: Dict[str, Any],
    content: List[str],
    workdir: Path,
    name: str,
) -> List[str]:
    """Parse one corpus with the official Drain class and its published settings."""
    import pandas as pd

    log_path = workdir / f"{name}.log"
    log_path.write_text("\n".join(content) + "\n", encoding="utf-8")
    parser = drain.LogParser(
        log_format="<Content>",
        indir=str(workdir),
        outdir=str(workdir),
        depth=setting["depth"],
        st=setting["st"],
        rex=setting.get("regex", []),
    )
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        parser.parse(f"{name}.log")
    parsed = pd.read_csv(
        workdir / f"{name}.log_structured.csv",
        dtype=str,
        keep_default_na=False,
    )
    templates = parsed["EventTemplate"].astype(str).tolist()
    if len(templates) != len(content):
        raise SystemExit(
            f"{name}: official Drain produced {len(templates)} templates for {len(content)} lines"
        )
    return templates


def load_published_rq2(cache_dir: Path, commit: str) -> Dict[str, Dict[str, float]]:
    """Read the first (corrected-2k) value of each Drain cell in the official RQ2 table."""
    source = fetch_file(RQ2_FILE, cache_dir, commit)
    rows = list(csv.reader(io.StringIO(source.read_text(encoding="utf-8"))))
    header = rows[0]
    if "Drain" not in header:
        raise SystemExit(f"Drain column not found in {source}")
    drain_column = header.index("Drain")
    published: Dict[str, Dict[str, float]] = {}
    for row in rows[1:]:
        if len(row) <= drain_column:
            continue
        parts = row[0].split()
        if len(parts) != 2 or parts[1] not in ("GA", "PA", "FTA"):
            continue
        try:
            figure = float(row[drain_column].split("/")[0].strip())
        except (ValueError, IndexError):
            continue
        published.setdefault(parts[0], {})[parts[1].lower()] = figure
    return published


def parse_args(argv: List[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", default=".cache")
    parser.add_argument("--commit", default=PINNED_COMMIT)
    parser.add_argument("--tolerance", type=float, default=PUBLISHED_TOLERANCE)
    parser.add_argument("--out", default="benchmark/results/official-drain.json")
    return parser.parse_args(argv)


def main(argv: List[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    cache_dir = Path(args.cache)

    # Reuse the official TA-Eval-Rep loader from the sibling validation module so
    # both independent recomputations are scored by exactly the same code.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import official_recompute as metrics

    drain = load_drain(fetch_file(DRAIN_FILE, cache_dir, args.commit))
    settings = load_settings(fetch_file(SETTINGS_FILE, cache_dir, args.commit))
    official = metrics.load_official(metrics.fetch_official(cache_dir, args.commit))

    import pandas as pd

    rows: List[Dict[str, Any]] = []
    for dataset in settings:
        csv_path = corpus_csv(cache_dir, dataset)
        frame = pd.read_csv(csv_path, dtype=str, keep_default_na=False)
        content = frame["Content"].astype(str).tolist()
        oracle = frame["EventTemplate"].astype(str).tolist()
        with tempfile.TemporaryDirectory() as temp:
            parsed = run_drain(drain, settings[dataset], content, Path(temp), dataset)
        measured = metrics.score_corpus(official, dataset, content, oracle, parsed)
        rows.append(
            {
                "dataset": dataset,
                "lines": len(content),
                "metrics": {
                    key: measured[key] for key in ("ga", "pa", "pta", "rta", "fta")
                },
            }
        )

    by_dataset = {row["dataset"]: row["metrics"] for row in rows}
    dataset_names = sorted(by_dataset)
    shared14 = sorted(name for name in dataset_names if name not in metrics.SHARED_14_EXCLUDED)
    macro16 = {
        key: metrics.macro(by_dataset, dataset_names, key) for key in ("ga", "pa", "fta")
    }
    macro14 = {
        key: metrics.macro(by_dataset, shared14, key) for key in ("ga", "pa", "fta")
    }

    published = load_published_rq2(cache_dir, args.commit)
    comparisons: List[Dict[str, Any]] = []
    compared_cells = 0
    for dataset in shared14:
        if dataset not in published:
            continue
        for metric in ("ga", "pa", "fta"):
            if metric not in published[dataset]:
                continue
            compared_cells += 1
            expected = published[dataset][metric]
            observed = by_dataset[dataset][metric]
            difference = observed - expected
            if abs(difference) > args.tolerance:
                comparisons.append(
                    {
                        "dataset": dataset,
                        "metric": metric,
                        "published": expected,
                        "rerun": round(observed, 6),
                        "difference": round(difference, 6),
                    }
                )

    report = {
        "official": {
            "repository": f"https://github.com/{REPOSITORY}",
            "commit": args.commit,
            "drainFile": DRAIN_FILE,
            "settingsFile": SETTINGS_FILE,
            "license": "Drain.py header: MIT; loghub-2.0 repository: GPL-3.0 (downloaded at run time, not vendored)",
        },
        "protocol": (
            "Official Drain parser with the published per-corpus depth, similarity threshold "
            "and preprocessing regexes, run over the Content column of the 2,000-line "
            "corrected annotation CSVs and scored by the official TA-Eval-Rep evaluator."
        ),
        "corpora": rows,
        "macro16": macro16,
        "macro14": macro14,
        "publishedRq2": {
            "source": f"https://github.com/{REPOSITORY}/blob/{args.commit}/{RQ2_FILE}",
            "column": "Drain (first value of each `A / B` cell)",
            "tolerance": args.tolerance,
            "comparedCells": compared_cells,
            "discrepancies": comparisons,
        },
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print(
        f"official Drain ({args.commit[:7]}): {len(rows)} corpora, "
        f"16-corpus macro GA {macro16['ga'] * 100:.2f}% / PA {macro16['pa'] * 100:.2f}% / "
        f"FTA {macro16['fta'] * 100:.2f}%; 14-corpus macro GA {macro14['ga'] * 100:.2f}% / "
        f"PA {macro14['pa'] * 100:.2f}% / FTA {macro14['fta'] * 100:.2f}%"
    )
    if comparisons:
        details = "; ".join(
            f"{item['dataset']} {item['metric'].upper()} {item['rerun']:.3f} vs {item['published']:.3f}"
            for item in comparisons
        )
        print(
            f"official RQ2 Drain column: {compared_cells - len(comparisons)}/{compared_cells} "
            f"cells within {args.tolerance}; differences: {details}"
        )
    else:
        print(
            f"official RQ2 Drain column: all {compared_cells} cells within {args.tolerance}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
