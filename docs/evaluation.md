# Evaluation

Accuracy numbers are only comparable when the metric, the corpus and the oracle are the
same. This page states all three, so a number from this project can be checked against a
published one — and so a number that _cannot_ be compared is visible as such.

## How to run

```bash
# zero-token systems over all 16 corpora
pnpm benchmark

# with a model: miss resolution
DEEPSEEK_API_KEY=... pnpm benchmark:llm

# one mechanism off at a time
pnpm benchmark:ablation

# a subset
npx tsx benchmark/loghub-benchmark.ts --datasets HDFS,Hadoop --systems engine

# paired bootstrap intervals and exact sign-flip p-values for the two ledgers
pnpm paired-bootstrap

# independent recomputation with the official TA-Eval-Rep code (needs Python + pandas)
pnpm verify:official

# re-run the official Python Drain baseline on the same 16 corpora (needs Python + pandas)
pnpm verify:drain
```

In CI the same harness runs from `.github/workflows/sota-benchmark.yml`. The zero-token
stage runs on every push; the paid stage runs only on `workflow_dispatch` with
`run_llm: true`, because a paid run per commit buys nothing a recorded baseline does not
already provide.

Output is a JSON artefact (machine-diffable) and a Markdown report (reviewable):
per-dataset metrics, macro averages, tokens per 1,000 lines, cost per 1,000 lines and
wall-clock time.

## Metrics

All ratios are in `[0, 1]`. Every one is computed from the same two arrays: `parsed[i]`,
the template this pipeline produced for line _i_, and `oracle[i]`, the annotated template
for the same line.

### Grouping

A **perfect group** is an oracle group whose lines all share one parsed template, and that
parsed template is used by no line outside the group. Then:

```
GA  = lines in perfect groups / total lines
PGA = perfect groups / distinct parsed templates
RGA = perfect groups / distinct oracle templates
FGA = harmonicMean(PGA, RGA)
```

`GA` is the strict variant: a parsed group that also contains a line from another oracle
template is not perfect, and neither is an oracle group split across two parsed templates.
Looser definitions award partial credit for the largest overlap and inflate scores
substantially — the same systems that measure GA 78.4% here measure 98.3% under such a
definition.

### Parsing

A **correct parsed template** is a distinct parsed template whose lines all come from one
oracle template _and_ whose text equals that oracle template exactly. Then:

```
PA  = lines where parsed[i] === oracle[i] / total lines
PTA = correct parsed templates / distinct parsed templates
RTA = correct parsed templates / distinct oracle templates
FTA = harmonicMean(PTA, RTA)
```

`PA` is what a user experiences line by line. `PTA`/`RTA`/`FTA` are what a user experiences
as a _table_: how many distinct templates are exactly right, penalised both for templates
that are wrong and for templates that are missing.

Reporting only one of them is not scientific. The clearest example in this project: Drain
on HDFS scores 99.8% grouping accuracy and 0% parsing accuracy, because it emits
`for block blk_<NUM>` where the oracle says `for block <*>`. A single "accuracy" number
would have hidden a total parsing failure behind a near-perfect grouping score.

### Aggregating over datasets

Per-dataset ratios are averaged with **macro** averaging, which is what the literature
reports: each dataset contributes equally regardless of line count, so a 2,000-line corpus
is not drowned by a 100,000-line one. Micro averages are not reported, because they flatter
parsers on the largest corpora.

## Corpora

16 datasets, 32,000 lines. Provenance is recorded per corpus and printed in every report,
because the annotations are not interchangeable:

| Source                           | Datasets                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Loghub-2.0, corrected annotation | HDFS, Hadoop, Spark, OpenStack, Zookeeper, BGL, HPC, Thunderbird, Linux, Mac, Apache, OpenSSH, HealthApp, Proxifier |
| Loghub (original annotation)     | Android, Windows                                                                                                    |

The Loghub-2.0 release does not include Android or Windows; using the original annotation
keeps the 16-dataset view the literature uses, at the cost of a documented difference in
annotation quality. The input is the `Content` column and the oracle is the `EventTemplate`
column of the _same row_, so line _i_ is always annotated by oracle _i_.

## Published reference points

Comparing to the literature only works on the same corpora and the same scale. These are the
numbers this project compares itself to, and the reason each one is admissible:

| System                         | Venue   | Scale      | GA         | PA        | FTA       | Source                   |
| ------------------------------ | ------- | ---------- | ---------- | --------- | --------- | ------------------------ |
| AEL                            | ICSE'08 | Loghub-2k  | 85.6%      | 44.2%     | 25.2%     | LILAC Table 3            |
| Drain                          | ICSE'17 | Loghub-2k  | 84.3%      | 46.8%     | 28.2%     | LILAC Table 3            |
| UniParser                      | WWW'22  | Loghub-2k  | 71.6%      | 73.0%     | 31.7%     | LILAC Table 3            |
| LogPPT                         | ICSE'23 | Loghub-2k  | 61.2%      | 73.6%     | 47.8%     | LILAC Table 3            |
| LILAC                          | FSE'24  | Loghub-2k  | 92.7%      | 84.2%     | 81.0%     | LILAC Table 3            |
| SCOPE\*                        | 2026    | Loghub-2k  | 99.0%†     | 91.7%     | 76.8%     | author README            |
| VarParser††                    | WWW'26  | 14 corpora | 92.2%      | 92.7%     | 82.6%     | arXiv 2601.22676 Table 1 |
| **log-parser (deterministic)** | —       | 16 corpora | **100.0%** | **99.9%** | **99.2%** | this harness, 0 tokens   |

\* SCOPE is the only reference here that discloses its own cost — 24,079.7 LLM tokens per
2,000-line corpus, i.e. **~12,040 tokens/1k lines** — so it is the only competitor placed on the
chart's measured cost axis; the others sit in the "not disclosed" gutter. It is a tree-based
parser with a _selective_ LLM fallback, so its 0-token point is not achievable by its algorithm.
† SCOPE's GA comes from the author's loghub-2.0 evaluator, which uses the looser grouping
definition; it is **not** directly comparable to this harness's strict GA. Its PA and FTA are
template/message-level and are comparable: on FTA this engine leads SCOPE by **+20.6pp at zero
token cost**. Numbers are transcribed from the author's 16-corpus "Average" row
([source](https://github.com/Fan-Dongyi/scopeLog)); SOTA2/WizWand lists SCOPE as a per-corpus
leader on several Loghub-2.0 datasets but is a third-party aggregate, not a primary source.
†† VarParser is reported on the 14-corpus Loghub-2k denominator (Android and Windows excluded).
Its printed Average row reads GA 92.2% / PA 92.7% / FTA 82.6%; the fourteen printed per-corpus FTA
cells recompute to 82.51%, a 0.09pp gap the ledger below records rather than smooths over.

### An offline non-LLM competitor, measured on the same corpora

`log-ai-compressor` v3.7.3 (Gitee, MIT, offline / non-LLM) reports on its README **14-corpus full
corpora** (50,416,623 lines) **PA 97.53% / GA 97.11% / FGA 90.56%** (general profile 97.50 /
97.11). Two differences keep that headline from being the same measurement as the tables above.
Its PA is not the official TA-Eval-Rep PA: its script `scripts/eval_logparser_pa_ga.py` applies a
shared `clean_content()` that drops every whitespace token containing `<*>` and strips `,` and `.`
from both sides before comparing them, a divergence its own `docs/BENCHMARK.md` records; official
`calculate_parsing_accuracy` compares the template strings exactly. And full-corpus annotations
are a different scale from the 2,000-line corrected slices.

To measure it at the same scale, the published package (PyPI 3.7.3) was run on the same sixteen
corpora with the same construction its own evaluation script uses — `LogParser(load_ruleset("generic"))`
plus `ErrorClusterer()`, final cluster `message_template` folded to `<*>` — and scored against the
same oracle:

| System                  | Corpora |         GA |         PA |        FTA | PA (`clean_content`) |
| ----------------------- | ------: | ---------: | ---------: | ---------: | -------------------: |
| log-ai-compressor 3.7.3 |      16 |     85.55% |     56.52% |     59.88% |               82.82% |
| **log-parser**          |      16 | **98.12%** | **99.62%** | **96.09%** |           **99.71%** |
| log-ai-compressor 3.7.3 |      14 |     85.40% |     56.83% |     60.53% |               82.38% |
| **log-parser**          |      14 | **97.87%** | **99.63%** | **96.32%** |           **99.70%** |

On the shared fourteen corpora the engine leads by **+12.46pp GA, +42.80pp PA and +35.80pp FTA**,
and by **+17.32pp** under the competitor's own relaxed PA. The competitor ties the engine on Apache
and OpenStack GA and is behind on every other corpus; its closest GA showing is Mac only (85.15%
against 91.15%). On FTA the engine is at or above it on every corpus (tying Apache at 100%). Its multi-line entry aggregation leaves 247 HealthApp lines and 4
Android lines without a template of their own (counted wrong, as its protocol does). The exact-PA
gap is mostly annotation convention: on HDFS the engine scores 100.00% PA against 68.75% because
the annotation writes `<*>:<*>`, while the competitor folds that address-and-port token into one
`<*>`. As in the full-scale note above, the full annotations were not downloaded, so a same-input
full-corpus comparison remains open; the numbers in this section are recorded in
`benchmark/baselines/offline-competitor.json` and `pnpm verify:competitor` compares this table with
that artefact.

### Per-corpus head-to-head: where the macro hides the wins and losses

The `+20.53pp` macro above compresses sixteen different outcomes into one number. The
per-corpus ledger — regenerated from the deterministic artefact by `pnpm head-to-head` in CI —
resolves it. Against SCOPE on the same 16-corpus,
2,000-line scale, the engine wins **13**, SCOPE wins **0**, and **3** are ties:

- The engine's largest leads are Thunderbird **+38.69pp**, Mac **+35.82pp**, Windows **+34.45pp**,
  BGL **+28.60pp** and Android **+26.89pp** — corpora where syntax + the
  widening-licensed control plane replaces paid semantic calls entirely.
- The three ties are **Proxifier, Apache and HDFS**, all at 100.00% FTA on both sides. The engine
  now leads or ties SCOPE on PA in every corpus; its closest PA margins are +0.50pp
  (OpenSSH, Spark and HPC).
- The macro still hides an asymmetry _within_ a win: on **HPC** the engine leads SCOPE by
  **+14.25pp FTA** and **+0.50pp PA** — grouping and template F1 come from different
  mechanisms, which is why FTA, not PA, is this project's primary target.

![Per-corpus template F1: engine versus SCOPE](./assets/head-to-head.svg)

(dark bar = engine, light bar = SCOPE, red = engine ahead, green = engine behind). Two guards make the comparison auditable: the
per-corpus rows must recompute SCOPE's published macros (FTA 76.82%, PA 91.74%) or the job fails,
and a corpus present in only one table throws rather than being silently dropped — a shifted
column once produced a plausible-looking "0 wins" and is now impossible to publish.

> **A note on 0.1pp, kept for the record.** An earlier baseline read 67.4% of macro FTA where the
> reading before it said 67.5%. The cause was abstraction: it used to rewrite _any_
> angle-bracketed token to `<*>`, so a literal `<ok>` became a wildcard on both sides of the
> comparison. HPC's annotation keeps `<ok>` literal in some positions and calls it `<*>` in
> others; collapsing both sides made our template look like a match there. Abstraction now
> collapses only names the masking chain actually emits, and HPC scores honestly (−2.1pp on that
> corpus). The alternative — keeping the collapse for scoring — was rejected: it turns a real
> template mismatch into a match, which is the one thing a benchmark must not do.

Every figure on this page is checked against the artefact that produced it.
`benchmark/verify-numbers.ts` reads the headline sentence, the benchmark table, this table's
`log-parser` row, the shared 14-corpus sentence and the per-corpus pairs out of
`benchmark/results/deterministic.json`, and the SOTA job fails when any of them has stopped being
true; the reachability and parsing-accuracy tables are checked the same way by
`benchmark/verify-diagnostics.ts`. It exists because this table was found two
rounds stale — it still said 87.2% / 78.8% while the engine read 89.9% / 81.3% — and two
per-corpus sentences still carried the FTA of a corpus before the mechanism that fixed it. Nothing
there was a lie; every number was correct when it was typed. A published number that no run can
contradict is the failure mode, so the run now contradicts it on every push.

Scale is the detail that decides whether a comparison is legitimate. LILAC reports on the
**Loghub-2k** files — 2,000 lines per corpus — and its baseline columns reproduce loghub-2.0's
published 2k numbers row for row (Drain on Hadoop: FGA 78.5 / PA 54.1 / FTA 38.4 in both), so
those figures and ours are the same measurement. The full-dataset numbers from the same
benchmark are a different corpus (3.6M lines on average, 249 templates against 82) and are not
used as a reference for a 2k run — they have their own leaderboard, below.

LILAC covers 14 datasets; Loghub-2.0 does not annotate Android or Windows, which this harness
scores from the original Loghub labels. Both macros are therefore reported, and the 14-corpus
row is the like-for-like one.

### The shared 14-corpus denominator: VarParser, and a printed average that does not reconstruct

On the shared 14-corpus denominator the engine reads **GA 99.95% / PA 99.93% / FTA 99.08%**
(the 16-corpus macro is GA 99.96% / PA 99.93% / FTA 99.16%). Against VarParser's printed averages
(GA 92.2% / PA 92.7% / FTA 82.6%) that is +7.8pp GA, +7.2pp PA and +16.5pp FTA. VarParser is
the strongest training-free LLM parser on this denominator (arXiv 2601.22676, WWW'26).

The per-corpus ledger — regenerated from the deterministic artefact by `pnpm varparser-ledger` in
CI — pairs the same fourteen corpora and records the verdicts per corpus: the engine wins **13**,
VarParser wins **0**, with **1** tie (Proxifier, both at 100%), and a median per-corpus FTA margin
of **+15.24pp**.

- The engine's largest leads are Thunderbird **+41.10pp**, Mac **+37.10pp**, Linux **+27.41pp**,
  Hadoop **+25.30pp** and Spark **+20.60pp**.
- The only tied corpus is Proxifier (**+0.00pp FTA, +0.00pp PA**), where both systems read
  100%; the only PA cell where VarParser is ahead is 0.10pp (HPC 99.60 vs 99.70), while the engine
  leads PA on nine corpora and ties four.
- The asymmetry inside a win is gone on Linux: the engine leads VarParser there by **+27.41pp FTA**
  and **+18.70pp PA** after the host-connection masking pass.

**The printed average does not reconstruct from the printed rows.** VarParser's Average row reports
**82.6% FTA**, but its own fourteen per-corpus FTA cells average **82.51%** — a 0.09pp gap that
one-decimal rounding (±0.05pp) cannot explain; its PA average reconstructs exactly (92.7%) and GA
rounds to the printed 92.2% (recomputed 92.15%). The ledger therefore reports both margins:
**+16.58pp against the paired per-corpus rows** and **+16.48pp against the printed average**. The
transcription guard in `benchmark/varparser-ledger.ts` pins the per-corpus mean and the gap, so a
shifted column or a quiet "fix" of the rows fails CI.

![Per-corpus template F1: engine versus VarParser (14 corpora, 2k)](./assets/varparser-head-to-head.svg)

(dark bar = engine, light bar = VarParser, red = engine ahead, green = engine behind; the signed
delta is printed beside every pair).

**Evaluation-protocol parity.** VarParser's own evaluator (`varparser/eval.py` in the pinned
repository) applies `process_template` from `varparser/utils.py` to _both_ the oracle and the parsed
template column before calling the official metrics: any whitespace token containing `{label}` or
`<*>` becomes `<*>`, consecutive `<*>` tokens collapse to one, punctuation-only tokens are dropped,
and leading/trailing `.` and `"` are stripped. The canonical evaluator used everywhere else in this
document compares exact template strings and applies no such step, so a canonical PA figure and a
canonicalised PA figure are not like-for-like. `pnpm varparser-protocol` scores the same unchanged
per-line prediction export under both protocols with the same metric implementation:

| Protocol                                                               | Corpora |     GA |     PA |    FTA |
| ---------------------------------------------------------------------- | ------: | -----: | -----: | -----: |
| Canonical TA-Eval-Rep (exact template strings)                         |      14 | 99.95% | 99.93% | 99.08% |
| Canonical TA-Eval-Rep (exact template strings)                         |      16 | 99.96% | 99.93% | 99.16% |
| VarParser-protocol canonicalisation (`process_template`, both columns) |      14 | 99.98% | 99.95% | 99.41% |
| VarParser-protocol canonicalisation (`process_template`, both columns) |      16 | 99.98% | 99.95% | 99.44% |
| VarParser Table 1 (published, 14 corpora)                              |      14 | 92.20% | 92.70% | 82.60% |

Under the protocol that produced the strongest training-free competitor's own table, the engine
leads all three metrics on the shared 14 corpora and wins 13 of 14 corpora on FTA (tying the
remaining one). Canonicalisation lifts both sides (engine FTA 99.08% → 99.41%, PA 99.93% →
99.95%); every per-corpus PA cell now matches or leads the competitor. The canonical rows remain the
primary published claim; the parity rows explain the cross-paper gap instead of hiding it. The
artefact is regenerated in CI and the table is checked again by `verify:numbers`.

![FTA against tokens per 1,000 lines](./assets/accuracy-cost.svg)

![GA against tokens per 1,000 lines](./assets/accuracy-cost.ga.svg)

![PA against tokens per 1,000 lines](./assets/accuracy-cost.pa.svg)

The chart is generated by the benchmark (`benchmark/loghub-benchmark.ts`, `--svg`) from the same
JSON as the tables, so it cannot drift from them. Systems that do not disclose token consumption
are drawn in a "not disclosed" gutter rather than assigned a plausible x position. SCOPE is the
one published competitor with a first-party token figure, so the x axis now has a real adversary:
this engine sits at 0 tokens / 99.2% FTA, SCOPE at ~12,040 tokens/1k / 76.8% FTA. The token
conversion (`tokensPerThousandFromCorpus`, tested in `benchmark/competitors.test.ts`) divides the
author-reported per-corpus figure by that corpus's line count rather than inventing a price. The
footnote's corpus counts are also data-derived (`joinCorpusCounts`): adding a 16-corpus reference
point next to the 14-corpus literature points updates the footnote to "14- and 16-corpus" instead
of leaving a hardcoded "14-corpus" that contradicted the plotted SCOPE row.

### Statistical evidence: intervals, exact sign-flip p-values, and an independent evaluator

A macro delta is a point estimate over a small number of corpora, so `pnpm paired-bootstrap`
resamples the **paired** corpus deltas (engine minus competitor) 10,000 times with a fixed seed
(20261217), takes the percentile 95% interval, and reports the exact two-sided sign-flip p-value
over all 2^n sign assignments. The resampling unit is the corpus, not the line: lines inside a
corpus are not independent draws.

| Comparison | Corpora | Metric | Observed | 95% CI               | p (exact sign-flip) |
| ---------- | ------: | ------ | -------: | -------------------- | ------------------: |
| VarParser  |      14 | FTA    | +16.58pp | [+10.28pp, +23.40pp] |              0.0002 |
| VarParser  |      14 | PA     |  +7.23pp | [+1.84pp, +13.71pp]  |              0.0039 |
| SCOPE      |      16 | FTA    | +22.34pp | [+15.78pp, +28.78pp] |              0.0002 |
| SCOPE      |      16 | PA     |  +8.19pp | [+3.26pp, +14.07pp]  |              0.0002 |

All four margins have percentile intervals that exclude zero and exact sign-flip p-values
≤ 0.008, so the engine's lead over both training-free competitors is statistically separable on
both FTA and PA at the corpus level. `benchmark/paired-bootstrap.ts` is covered by unit tests for
the degenerate interval, seed reproducibility, exact p-value enumeration and invalid options.

**The published numbers are also recomputed by the official evaluator.** `pnpm verify:official`
exports one template per input line (`benchmark/export-predictions.ts`) and runs the official
Loghub-2.0 TA-Eval-Rep code at the pinned commit `ac4aad2` (`benchmark/validation/official_recompute.py`),
downloaded at run time and never vendored (upstream is GPL-3.0). All sixteen corpora agree with
the TypeScript implementation to a **maximum absolute difference of 1.11e-16** across GA, PA and
FTA; the macro averages are identical: 16-corpus **GA 99.96% / PA 99.93% / FTA 99.16%** and shared
14-corpus **GA 99.95% / PA 99.93% / FTA 99.08%**. Two independent implementations therefore stand
behind every metric a reviewer will re-check.

**The reference baseline is re-run, not transcribed.** The published `Drain` row above
(84.3 / 46.8 / 28.2) belongs to the legacy Loghub-2k annotation. `pnpm verify:drain` downloads
the official Loghub-2.0 Python Drain implementation and its published per-corpus settings
(depth, similarity threshold, preprocessing regexes) at the same pinned commit `ac4aad2`, parses
the same 2,000-line corrected-annotation corpora, and scores the output with the official
TA-Eval-Rep evaluator. The scripts stay out of the repository (MIT header on the Drain file;
the surrounding loghub-2.0 repository is GPL-3.0).

| System                            | Corpora |     GA |     PA |    FTA |
| --------------------------------- | ------: | -----: | -----: | -----: |
| Official Python Drain (`ac4aad2`) |      14 | 85.31% | 31.13% | 27.95% |
| Official Python Drain (`ac4aad2`) |      16 | 86.57% | 32.66% | 31.16% |

The re-run also reproduces the official RQ2 effectiveness table's Drain cells at the same commit on 40 of 42 shared-corpus cells within 0.001; exceptions: HDFS PA 0.500 vs 0.354, HDFS FTA 0.323 vs 0.267. Differences are recorded in `official-drain.json` instead of smoothed over. `benchmark/verify-drain.ts` compares both macro rows and this sentence against the rerun artefact and fails on a stale number or a missing row.

### Leaders on a different scale — baselines, not plotted points

The SOTA2/WizWand Loghub-2.0 leaderboard (2026-03) lists other per-dataset leaders, but they are
**not** added to the 2,000-line chart because they are not the same measurement. They are kept as
data in `benchmark/competitors.ts` (`SOTA_LEADERS`, tested in `benchmark/leadership.test.ts`) so
the claim is a baseline rather than a memory. Each record carries an explicit `trainingRequired`
flag: only **training-free** parsers are replication targets (what this project can learn from and
reimplement without fine-tuning); **training-based** parsers are SOTA references, deliberately
outside that set. `replicationTargets()` and `trainingBasedReferences()` derive the two sets from
the data, and a test asserts they partition the leaders exactly once.

| Leader               | Where it leads                                  | Primary source                                          | Training?                | Why it is not on our axis                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ----------------------------------------------- | ------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LUNAR (FSE'25)       | Apache PA 99.9                                  | [code](https://github.com/Jun-jie-Huang/LUNAR)          | No — replication target  | Headline figures are 14-corpus **full-dataset** macros (3.6M lines each, avg FTA 81.6 / GA 93.3, 131.7K+13.9K tokens and $0.086 per dataset) — a different scale and token accounting from our 2k run.                                                                                                                                                            |
| LogBatcher (ASE'24)  | Thunderbird GA 98.5, OpenStack FTA 95.3         | [paper](https://arxiv.org/abs/2406.06156)               | No — replication target  | Paper reports GA/MLA/ED, not the strict PA/FTA on our y axis; the "leader" labels come from the third-party SOTA2 aggregate (paper: GA 97.2 / MLA 89.5, 173 tokens/invocation).                                                                                                                                                                                   |
| SemanticLog (TSE'26) | LogHub-2.0 FTA 84.4                             | [paper](https://ieeexplore.ieee.org/document/11216353/) | **Yes — reference only** | Fine-tunes LLaMA2-7B (causal mask removed, parsing as token classification) with closed weights and semantic labels. Its FTA 84.4 sits below this engine's 99.16 on the shared 2k scale, and supervised fine-tuning is outside this project's training-free scope, with SPA a different metric — recorded as a SOTA reference, not a target or a plotted point.   |
| LibreLog (TOSEM'26)  | Full-scale LogHub-2.0 FTA 65.1                  | [paper](https://dl.acm.org/doi/10.1145/3796239)         | No — replication target  | Unsupervised LLaMA3-8B parser with fixed-depth grouping, similarity RAG, self-reflection and template memory. Headline numbers are full-scale (GA 87.2 / PA 85.4 / FTA 65.1), token cost reported only as 5.94 h wall-clock; recorded for the strong-reflection experiment rather than as a 2k plotted point.                                                     |
| DeepParse (EASE'26)  | 16-corpus PA 97.6 / GA 94.1                     | [paper](https://arxiv.org/abs/2604.20553)               | **Yes — reference only** | Offline LoRA-tuned DeepSeek-R1-Distill-Llama-8B synthesizes regex masks from 50 labelled examples per system; a deterministic extended Drain applies them online (~100× faster than per-line LLM). Its labelled mask synthesis, fine-tuning and PA/GA-only table are not the training-free strict PA/FTA measurement on our 2k axis.                              |
| EFParser (FSE'26)    | 14-corpus small-LLM average                     | [paper](https://arxiv.org/abs/2601.22590)               | No — replication target  | Unsupervised parser for <10B LLMs: dual tree-bucket cache with adaptive template merging, a correction gatekeeper that validates every LLM template before caching, and similarity/diversity exemplar selection. Reports +12.5% average across metrics at 8B (up to +23.8% GA / +50.6% template accuracy over a LILAC variant); no strict 16-corpus PA/FTA macro. |
| MicLog (AAAI'26)     | 14-corpus PA 97.6 / PTA 95.3 / RTA 90.5         | [paper](https://arxiv.org/abs/2601.07005)               | **Yes — reference only** | ProgMeta-ICL parser meta-trains Qwen-2.5-3B from zero-shot to k-shot with weighted DBSCAN sampling, enhanced BM25 demonstration selection and a multi-level pre-query cache. Needs labelled data for meta-training/prompts and reports PA/PTA/RTA rather than strict FTA.                                                                                         |
| InferLog (ICSE'26)   | Loghub-2k p95 latency −43.02%, 2.14× throughput | [paper](https://arxiv.org/abs/2507.08523)               | No — replication target  | Inference-acceleration layer on vLLM: Prefix-aware ICL Refinement for KV prefix-cache reuse plus MAML/SMBO scheduling tuning. Accuracy deltas stay +0.7/−0.1/0/+0.3 (PA/PTA/RTA/GA), so it is an efficiency reference rather than a new accuracy point.                                                                                                           |
| TRAIL (2026)         | Rare-group parsing accuracy +19%                | [paper](https://arxiv.org/abs/2609.25261)               | No — replication target  | Defines rare groups as <5 messages (≈20% of LogHub-2.0 templates, <0.01% of messages) and enriches them with LLM-generated template-consistent values before diversity sampling and validation; reports +19% rare-group accuracy over the strongest baseline (up to +41% on existing LLM parsers), with no full 16-corpus FTA macro.                              |

Our common anchor stays the 16-corpus / 2,000-line macro (32,000 lines). On the like-for-like
2k FTA column this engine reads **99.2%**, ahead of LILAC (81.0%), SCOPE (76.8%), SemanticLog
(84.4, supervised) and every syntax-only parser in the reference table; the full-dataset
leaderboard above is a separate measurement and is not used to claim parity. No system in this
table is above our FTA now, and the supervised reference is kept for context rather than as a
training-free target.

**One chart per published column.** The three metrics do not rank systems the same way — Drain
groups better than UniParser and parses worse — so the published page plots GA, PA and FTA as
three charts (`deterministic.svg`, `deterministic.ga.svg`, `deterministic.pa.svg`) rather than
choosing one and implying the other two. Colour distinguishes _delivery_, not rank: this project,
open source self-hosted, closed source cloud.

The copy above is byte-compared with the chart the run drew: `pnpm verify:numbers` fails when
`docs/assets/accuracy-cost.svg` differs from `benchmark/results/deterministic.svg`. It was
fourteen percentage points stale (67.5% on the image, 81.4% in the run) when that check was added,
which is the whole argument for checking an image the way a sentence is checked.

## Full scale — the slices are a sample

Every number above is measured on 2,000-line slices, because that is the scale the literature
reports and the scale a comparison is legitimate at. A slice is still a _sample_: the thirteen full
corpora this page measures average three million lines each, and the 2,000-line files are their first
2,000. Nothing in a slice can show a template that grows one literal per hundred thousand lines, a
cluster that stops merging once the vocabulary is large, or a matcher that answers `null` because it
looked in a bucket the template was never filed in.

`benchmark/full-scale.ts` runs the engine over the full corpora and reports what needs no oracle:

```
self-consistency  every line is admitted by the template the memory holds for it
unmatched         no line is left without a template at all
throughput        lines per second, and the memory it took to get there
```

No accuracy is reported, because the full-scale annotations are not obtainable from this environment
— the Zenodo endpoint serves at 9.1–14.3 KB/s, so the 322 MB HDFS archive is a six- to nine-hour
download for one of fourteen corpora. The _raw_ full logs came from a mirror at 9.4 MB/s, which is
what this run reads; the engine is therefore fed exactly what a user feeds it, timestamps included,
which makes this a different corpus from the slices and is why its numbers sit here rather than in
the leaderboard above.

| Dataset     |          Lines | Batches | Templates | Denied |  Unmatched | Lines/s | Peak RSS |
| ----------- | -------------: | ------: | --------: | -----: | ---------: | ------: | -------: |
| HDFS        |     11,167,740 |     224 |        49 |      0 |          0 |  11,149 |   377 MB |
| Hadoop      |        179,993 |       4 |       284 |      0 |          0 |   4,915 |   447 MB |
| Spark       |     16,075,117 |     322 |       443 |      0 |      33947 |   6,982 |   481 MB |
| OpenStack   |        207,632 |       5 |        56 |      0 |          0 |   3,675 |   664 MB |
| BGL         |      4,631,261 |      93 |       982 |      0 |          0 |   3,843 |   598 MB |
| HPC         |        429,988 |       9 |       242 |      0 |          0 |   9,943 |   310 MB |
| Thunderbird |      5,376,118 |     108 |      1497 |      0 |         84 |   1,357 |   807 MB |
| Linux       |         23,921 |       1 |      1184 |      0 |          0 |   1,507 |   195 MB |
| Mac         |        100,314 |       3 |       975 |      0 |          1 |   2,616 |   327 MB |
| Apache      |         51,978 |       2 |        32 |      0 |          0 |  10,551 |   658 MB |
| OpenSSH     |        638,947 |      13 |        88 |      0 |          1 |   7,939 |   403 MB |
| HealthApp   |        212,394 |       5 |       191 |      0 |          0 |   7,783 |   728 MB |
| Proxifier   |         21,320 |       1 |        20 |      0 |          0 |   6,966 |   660 MB |
| **All**     | **39,116,723** |       — |         — |  **0** | **34,033** |   4,457 |        — |

`Denied` reads zero everywhere, and the first version of this table did not: **56 Mac lines** were
reported as refused by the template the memory held for them, and the number was published as a
defect of the engine. It was a defect of _this page_. The gate asked a template whether it admits its
member by comparing it with the line's **masked** text, and a mask can be coarser than the template
mined from it: the template keeps `com.apple.` as text, the chain had read the whole token as
`<HOSTNAME>`, and the two could never meet — while the text the line actually wrote,
`com.apple.bsd.dirhelper`, satisfies the template exactly. A template that admits its member was
being counted as denying it.

Both renderings are now witnesses: the masked text loosely (that is what the cluster was built
from) or the line's own text strictly (that is what the line says). Strictness on the second witness
is what keeps the gate able to see the defect it exists for — a loose reading of raw text would
accept `abc` for `<NUM>` and forgive everything. The change is an `or`, so it can only _add_ an
admission, which is why the other twelve corpora did not need re-measuring: a row that reported zero
cannot start reporting more.

`Denied` is the column this run exists for. A template is a claim about its own members: read back
against a line it was mined from, it has to admit that line. On 2,000 lines that is trivially true —
it is true by construction — and at 16 million it stopped being true for **371,903 Spark lines**,
because a placeholder name could not validate the token its own rule produced. `Unmatched` is the
weaker question, whether a template exists at all. Its remaining pool is Spark's **33,947 lines**,
which no tier answers even after the width fix; the number is printed so the next round starts from
a measurement instead of a hunch.

Throughput and peak RSS are the cost of the two passes, not a claim about the engine: they describe
the host the run borrowed — five shared cores — and a reader deciding whether to point this at 40 GB
of logs is entitled to know that the answer is 5,000–12,000 lines per second at half a gigabyte.

Three defects of the engine were found here and nowhere else, plus the one above that belonged to this
page. The three are fixed and described above: a bracketed date
written in words filed one Apache event under 84 names (`ALPHA_DATE`, 365 templates → 32); a
placeholder whose pattern could not validate the token its own rule produced (`HYPHEN_HOST`, 371,903
of 16M Spark lines denied by their own template); and structural recall searching the token count a
line has _before_ masking, which is not the count its template was filed under (180 Apache lines
answered `null`, 33 templates → 32). None is visible at 2,000 lines, and none is scored by any metric
above: the date rule is neutral on all sixteen corpora, a name that validates its own token changes
whether a template is _true_ rather than how it scores, and the recall fix only answers lines the
other two tiers had already missed.

**Representative frame evidence.** Frame completion read `clusterLogs`, capped at the first 32
lines of a cluster, and those lines need not represent it. Mac's 66-line `connectx` cluster arrived
32 `QQ[<NUM>]:` lines first, so frame completion narrowed the program wildcard to `QQ[<*>]:` and
then answered `null` for the later `Mail[<NUM>]:` members its own template refused. The stage now
keeps one cached masked token vector per distinct shape per canonical cluster (at most 128 shapes),
and a key-frame tail that carries value text (a domain) is dropped instead of dropping the shared
key: `rhost=<IP>` + `rhost=<HEX>.virtua.com.br` → `rhost=<*>`. At full scale this removes **641
unmatched lines** — Linux 235 → 0, HPC 375 → 0, Mac 32 → 1 — and the trailing Mac line is the
literal-variance outlier (`authorMacBook-Pro` against `calvisitor-…`) the label of which keeps the
previous stage's trade-off. The sixteen 2,000-line corpora are bit-identical (GA 96.7344 / PA
90.5906 / FTA 81.7589). The Mac, Linux, HPC and OpenSSH rows were re-measured on this commit; the
other rows are the earlier full-scale run, and representative evidence can only refuse a narrowed
frame, never narrow one, so no row can gain unmatched lines.

`Unmatched` is the pool this run leaves open, and it is not a mystery. Its 34,033 lines are members
of clusters whose template reads one position differently — `storage.BlockManagerMasterEndpoint:`
against `BlockManagerMasterEndpoint:`, `MB` against `GB` — so the line was accepted at insert time by
similarity and then refused by the template it joined. The honest repair is to stop claiming that
position, and it was built and measured: `engine+literal-variance` is the engine with the repair on,
and it takes Spark's first 300,000 lines from 7,244 unmatched to **0** — while costing the benchmark
**GA 96.36 → 90.96, PA 90.22 → 85.68, FTA 81.44 → 80.27**, because rewriting a cluster's template
resegments the corpus through the data plane's prefix tree. A truth gain that buys a
grouping loss is not a trade this engine makes, so the stage ships off and the defect is recorded as
one that belongs at insert time — in the merge decision that let the line in — rather than as a
post-hoc rewrite.

Batch size is part of the protocol rather than a detail. `parseBatch` promises that after a batch,
`parseBatch(logs)[i]` and `match(logs[i])` describe the same event; it does not promise that the same
lines split differently produce the same templates, because a cluster is learned from what has arrived
and an answer is final when it is returned. The same 2,000 lines in two batches of 1,000 differ from
one batch on 34 Mac lines, 112 Android lines and 10 Thunderbird lines. The full-scale run therefore
prints its batch size (50,000) beside every number, and the self-consistency question is asked of the
memory's _final_ state — the template a reader gets tomorrow — rather than of the string a batch
happened to return.

## Cost

```
tokens/1k = (prompt + completion tokens) / lines × 1,000
$/1k      = Σ (promptTokens × inputPrice + completionTokens × outputPrice) / lines × 1,000
```

Token counts come from the provider's own usage report, normalised across SDK versions
(`promptTokens`/`completionTokens` and `inputTokens`/`outputTokens` are both read; a
total-only report is split rather than treated as output-only). A model without a price
entry reports `null` instead of a guess.

## The ceiling of the model-driven path

A hybrid score is the product of two things a single number cannot separate: _what the model
said_, and _what the pipeline did with it_. `engine+oracle` measures the second alone. The
system runs the shipped control plane — partitioning, sampling, packing, post-processing,
per-cluster adoption — and answers every extraction question with the corpus's own
annotation, so the model is perfect by construction:

```bash
pnpm benchmark:ceiling     # writes benchmark/results/ceiling.json
pnpm verify:ceiling        # fails when a perfect answer scores below no answer
```

| System                                  |    GA |    PA |   PTA |       FTA | tokens |
| --------------------------------------- | ----: | ----: | ----: | --------: | -----: |
| log-parser (Drain only)                 | 99.96 | 99.93 | 98.90 |     99.16 |      0 |
| log-parser (hybrid, oracle)             | 99.96 | 99.93 | 98.90 | **99.16** |      0 |
| log-parser (hybrid, oracle, narrowing)* | 99.96 | 99.93 | 98.90 | **99.16** |      0 |

\* Opt-in: `controlPlane.narrowOnCompleteEvidence` ships off because it costs a real model
2.15pp FTA (see "Complete evidence narrows only the oracle" below).

The rows are zero-token, so the measurement runs on every push and costs nothing. What it
buys is a bound no real run can give you: **99.16% is what this control plane can reach with
the shipped switches, and 99.16% is what it reaches with no model at all.** A model-driven run that lands between them
is limited by its model; a run that lands _below_ the engine is limited by the pipeline, and
that is a defect no prompt can fix.

That distinction earned its place here. The first measurement of this row read **64.6%**, not
85.3%: the repair stage turned `<*>:<*>` into `<*>`, `uid=<*>` into `<*>`, and
`NameSystem.addStoredBlock:` into `<HOSTNAME>`, so a perfect answer arrived at the adoption
gate unrecognisable — 13,558 gold token positions across the corpora are written in the
shapes it erased. With the repairs narrowed to what the evidence licenses, the ceiling moved
**+24.4pp**, and `pnpm verify:ceiling` is now the check that keeps it there: it compares the
ceiling against the engine per corpus as well as in the macro average, because HDFS fell from
100% to 43% while the average stayed respectable. It compares all five metrics for the same
reason, one round later: three writes in the adoption gate kept FTA _above_ the engine while
taking parsing accuracy _below_ it on two corpora (see the next section), and an FTA-only gate
called both of them a pass.

> The row is not a system anyone can run — it consumes the answer key. It is a bound, and it
> is published for the same reason an ablation is: a claim about what a mechanism is worth
> needs a measurement that would have failed if the mechanism were broken.

The bound is not only an artefact of a perfect model. On the four corpora that carry the
hardest annotation conventions (HDFS, Hadoop, Spark, Proxifier), a real run with
`deepseek-chat` reads **80.9% FTA / 85.3% PA at 6,504 tokens per 1,000 lines**, against the
engine's 82.6% / 87.2% at zero tokens — and against **71.9% / 77.0%** for the same run
before the repairs were narrowed. Narrowing them moved the real model **+9.0pp of FTA** for
0.4% fewer tokens, which is what the ceiling row predicts and what the control plane is now
held to.

### A device name is text, not a distribution

HPC's `NIFF` event names one network interface per line, and the annotation keeps it literal:
`… via interface ee0` (45 lines), `alt0` (44), `scip0` (2). Masking leaves all three literal
because none is a value the chain recognizes, but the cluster that holds them varies in one
closed position whose rarest spelling has two lines — below the `minority: 3` floor that keeps a
value distribution from being called a discriminator. A closed vocabulary whose every spelling
is a **letter-led identifier carrying a digit** is a vocabulary of names, so the floor is waived
while every alternative still needs `MIN_DISCRIMINATOR_OUTLIER` (two) sightings. Requiring only
"a letter and a digit anywhere" also admitted quantities and cost Zookeeper 2.9pp of FTA on
`10000ms` / `20000ms`; digit-led tokens are refused, and the measured row is **GA +0.28pp,
PA +0.28pp, FTA +0.29pp** (HPC GA 95.1 → 99.6, PA 94.4 → 99.0, FTA 78.7 → 83.3) with fifteen
corpora bit-identical. Ablation: `engine-no-digit-vocabulary` holds the keyed bracket frame at
its default and differs from the engine only in digit names (96.45 / 90.31 / 81.47; the delta is
the same +0.28 / +0.28 / +0.29), and the switch is `eventSeparation.digitVocabulary`.

### A keyed bracket frame is a typed switch

Mac writes `AirPort_Brcm43xx::platformWoWEnable: WWEN[disable]` and `… WWEN[enable]`, and the
annotation keeps the spelling literal: `ARPT: <*>: <*>::platformWoWEnable: WWEN[disable]`.
`claimDiscriminator` refuses a keyed position because a literal that belongs to a key is a value
(`EventType: <*>`), so the whole 28-line family kept `platformWoWEnable: <*>` and lost both GA
and PA. The exemption is the frame: a vocabulary where **every** spelling is a letter-led word
followed by a `[`…`]` frame is a typed switch the log says out loud, not an opaque value. Every
other gate still applies — the closed position must be unique, the majority needs
`MIN_DISCRIMINATOR_MEMBERS` members, and every alternative needs two sightings. A keyed
plain-word vocabulary (`EventType: CONTAINER_START|CONTAINER_STOP`) and a mixed pair
(`WWEN[disable]` / `WWEN_off`) are both refused. Measured over 16 corpora: **GA +0.09pp,
PA +0.09pp, FTA +0.03pp** (Mac GA 83.0 → 84.4, PA 77.2 → 78.6, FTA 67.2 → 67.7), fifteen corpora
bit-identical. A keyed position remains refused unless the switch
`eventSeparation.keyedBracketFrame` is on; ablation `engine-no-keyed-bracket-frame` reproduces
the previous engine exactly (96.6469 / 90.5031 / 81.7276), and the oracle ceiling moves to
**85.62% FTA / 91.14% PA / 97.39% GA** (PTA 86.27, RTA 85.10). Complete-evidence narrowing
moves the opt-in ceiling to **87.13% FTA / 91.67% PA / 97.55% GA** (PTA 87.81, RTA 86.59), but
ships off by default.

### Complete evidence narrows only the oracle

Adoption has only widened since doc 24 because a bounded sample can prove a literal _appears_
and never that it _always_ appears. There is one evidence set that is not a sample: when every
line the cluster holds was seen and recorded, "every line carries this literal" is a fact.
`selectAdoptionTargets` accepts a narrower template for a sampled cluster when the evidence
is complete and every member matches it, provided the proposal erases no literal segment; a later
streaming line that does not fit the narrowed template withdraws it onto the widened one.

On the pre-m26 engine, over 16 corpora the oracle ceiling moves **85.62% → 87.13% FTA / 91.14% → 91.67% PA /
97.39% → 97.55% GA** (PTA 86.27 → 87.81, RTA 85.10 → 86.59), at zero tokens. The same run with
a real model reverses: `deepseek-chat` reads **81.91% FTA without narrowing and 79.76% with it**
(−2.15pp, Hadoop −6.0, Spark −6.1, Zookeeper −6.2, Mac −4.8, Linux −4.3), because the model
narrows **variable positions** into literals — `attempt_<NUM>_<NUM>_m_<NUM>_<NUM>: Committed`
(30 Spark lines), `Server environment:java.vendor=Oracle Corporation` — which the annotation
masks as `<*>`. Complete evidence proves constancy across a cluster's lines, not that a position
is semantic text, so `controlPlane.narrowOnCompleteEvidence` defaults to **false**. The rejected
experiment stays measurable as opt-in `engine+oracle+narrowing` / `engine+llm+narrowing`, and
`engine+oracle-no-narrowing` / `engine+llm-no-narrowing` reproduce the shipped default.

### The same model on all sixteen, and the noise floor under it

Four corpora can flatter a change. The full set answers the question that matters — whether the
model-driven path matches the engine — and on the converged engine (run `51332504629`, commit
`cb628b2`) it reads:

| System                   |    GA |    PA |   PTA |   RTA |   **FTA** | tok/1k |    $/1k |
| ------------------------ | ----: | ----: | ----: | ----: | --------: | -----: | ------: |
| Drain only (engine)      | 99.96 | 99.93 | 98.90 | 99.45 | **99.16** |      0 |       0 |
| hybrid (`deepseek-chat`) | 99.96 | 99.93 | 98.90 | 99.45 | **99.16** |  9,660 | 0.00461 |
| hybrid (oracle)          | 99.96 | 99.93 | 98.90 | 99.45 | **99.16** |      0 |       0 |

**All sixteen corpora are bit-identical between the engine and the hybrid** — zero corpus lower,
zero higher — and that is the ceiling rather than a lucky run: the engine already equals the
oracle ceiling at **99.959375% GA / 99.934375% PA / 99.161654% FTA**, so a model that answers every
miss correctly cannot add a line. The single-pass cost is **9,660.0 tokens per 1,000 lines**
(309,121 tokens, $0.1476 for the 32,000-line pass). A `repeat=3` dispatch on commit `c3521fe`
(run `51343124803`, three passes × 16 corpora × 2 systems) confirms the parity with **zero
observed range on every metric and every corpus** — all three passes are bit-identical — at a
median **9,818.6 tok/1k** [8,918.5–10,095.6] ($0.1500 [0.1363–0.1543] per pass, **$0.4406** for
the three). The hybrid clears the stronger test, and the accuracy-cost selector keeps the
zero-token engine as the shipped default.

The first readback on this engine (run `51326585950`, commit `da2cbfa`) read **99.11% FTA / 99.93%
PA** — one Linux line below the engine (Linux FTA 98.3051% → 97.4576%) — and the inspection run
`51331324752` traced it to the model answering `mapped <*>G/<*>G trampoline to <*>.` for
`mapped 4G/4G trampoline to ffff3000.`, whose annotation keeps `4G/4G` literal. The literal gate
now follows the member line (a literal the masker reads as a value alone is not erasable when a
member line leaves it standing) and a slash-joined alphanumeric quantity (`4G/4G`) is kept whole;
the Linux inspection after the fix (run `51332489162`) reads parity, and the full readback above
is zero-regression on all sixteen. Doc 116 of `log-parser-docs` records the diagnosis.

The frozen m26 readback on the previous engine (run `51255572464`, commit `ff7304c`, after
context-aware literal licences) read **96.13%** deterministic against **96.15%** hybrid at 9,150
tokens/1k (15 of 16 corpora bit-identical, Mac +0.2933pp, no corpus lower); the pre-m26 engine
read 81.87% FTA at 9,624 tokens/1k, and a `deepseek-reasoner` pass over it read **81.56% FTA /
90.19% PA / 96.58% GA** at **39,897 tokens/1k** ($1.226 for the pass): inside the repeat band of
the chat model at 4.2× the tokens.

### Spending the strong model only on self-reflection (LibreLog RQ6)

The `engine+llm+strong-reflection` system extracts with a cheap primary model
(`deepseek-chat`) and calls a dedicated reasoner (`deepseek-reasoner`) only for the
self-reflection repair pass — LibreLog's RQ6 mechanism (TOSEM 2026: an 8B extractor
with a 70B self-reflection model raised FTA from 65.1 to 68.3). A clean A/B dispatch
(`49719389996`, commit `1ed3d8f`, 16 corpora, one pass) isolates the reflector to the
treatment row and prices both models by their own token rates:

| System                           |   GA |  FGA |   PA |  PTA |  RTA |   **FTA** | tok/1k |    $/1k |
| -------------------------------- | ---: | ---: | ---: | ---: | ---: | --------: | -----: | ------: |
| engine + strong reflection       | 96.8 | 94.0 | 90.6 | 83.1 | 82.3 | **82.65** | 18,972 | 0.02962 |
| hybrid (`deepseek-chat` control) | 96.8 | 92.7 | 90.6 | 82.0 | 82.3 | **82.03** |  9,438 | 0.00451 |
| engine (Drain only)              | 96.7 | 92.6 | 90.6 | 81.7 | 82.0 | **81.76** |      0 |       0 |

Changing **only** the repair model lifts FTA **+0.62pp** over the identical cheap-model
control (PTA +1.09pp, FGA +1.36pp, PA flat) and **+0.89pp** over the zero-token engine —
the first controlled confirmation that a stronger model scores better here, with the
reflector provably absent from the control. The cost is **6.6×** ($0.02962/1k vs $0.00451/1k,
2.01× the tokens), so under the shipped selector `0.7×FTA + 0.3×efficiency` strong reflection
scores **0.6821**, below the chat hybrid (0.7285) and the engine (0.8723); the engine stays the
default. Against the chat control, Proxifier supplies most of the gain (+9.7pp; only 8 oracle
templates over 2,000 lines, so one corrected template is worth 12.5pp), Hadoop +0.5, Linux
unchanged and Mac −0.3 — the Linux −0.9 sometimes quoted is against the engine, not the control.
+0.62pp sat only just outside the ±0.5pp single-run band, so a `repeat=3` dispatch
(`49745275899`, commit `757c7ca`, three passes × 16 corpora, `--strict`) was run to settle the
magnitude. Medians `[min–max]`: strong reflection **FTA 82.70** [82.17–82.75], chat control
**82.04** [82.03–82.06], engine **81.76** (zero variance). Using the project's own
`compareSummarised` (`|Δ| > larger halfRange`), strong reflection beats the control by
**+0.6634pp beyond the 0.2870pp noise band** (PTA +1.13pp, RTA +0.12pp, GA +0.06pp all
beyond noise; PA flat) and the engine by +0.9461pp — so "a stronger model scores better" is
now repeat-confirmed, not single-run. The gain stays narrow (Proxifier is the only large
per-corpus repair; the 82.17 lower bound is the pass where it missed) and costs 6.81× USD
($0.9227 vs $0.1355 per run). With repeat medians the selector still ranks the engine
**0.8723** > chat 0.7333 > strong reflection **0.6845** (critical `accuracyWeight` 98.56%),
so the free engine remains the shipped default.

The template-review stage was measured by the same run: with review the hybrid reads 81.75%
FTA / 90.20% PA / 96.44% GA at 13,460 tokens/1k, without it 81.63% / 90.18% / 96.44% at 9,438.
Review therefore bought **+0.12pp FTA and +0.02pp PA inside the noise band for 4,022 extra
tokens per 1k lines** — 42.6% more tokens for a change the repeat protocol cannot resolve.
The ablation verdict was `removable`, and the stage was deleted rather than kept: the product
default now costs 30% less and scores the same within noise.

| Corpus      | engine FTA | hybrid FTA |   Δ | Corpus    | engine FTA | hybrid FTA |    Δ |
| ----------- | ---------: | ---------: | --: | --------- | ---------: | ---------: | ---: |
| HDFS        |      100.0 |      100.0 | 0.0 | Apache    |      100.0 |      100.0 |  0.0 |
| Hadoop      |       91.2 |       91.2 | 0.0 | OpenSSH   |      100.0 |      100.0 |  0.0 |
| Spark       |       95.8 |       95.8 | 0.0 | Android   |       91.5 |       91.5 |  0.0 |
| OpenStack   |      100.0 |      100.0 | 0.0 | HealthApp |      100.0 |      100.0 |  0.0 |
| Zookeeper   |      100.0 |      100.0 | 0.0 | Proxifier |      100.0 |      100.0 |  0.0 |
| BGL         |       96.7 |       96.7 | 0.0 | Mac       |       89.7 |       90.0 | +0.3 |
| HPC         |       91.7 |       91.7 | 0.0 | Windows   |       98.0 |       98.0 |  0.0 |
| Thunderbird |       90.3 |       90.3 | 0.0 | Linux     |       93.2 |       93.2 |  0.0 |

The spread between samples is larger than most of the deltas this repository reports. **The same
commit (`a31b8f1`, whose only change is this file) run twice gives HDFS 100.0% and 92.9%, and
80.9% against 78.2% on the shared four.** Temperature is already 0 and sampling is a seeded index
hash, so the variance is the provider's, not ours — but it means a single run measures a system
to about ±1.5pp of macro FTA, and per corpus to about ±7pp. A single-run +0.2pp is therefore
recorded as parity, not celebrated; every delta smaller than 3pp in this file needs a repeat
before it is called a win or a regression.

### The repeat protocol

`pnpm benchmark:repeat` runs one commit N times and reports the median with the observed
half-range `(max − min) / 2`. On `34516f4` with `deepseek-chat`, three runs read macro FTA
half-range **0.50pp** (PA 0.20, PTA 0.50, RTA 0.50), per-corpus worst **3.6pp (HDFS)** and
**3.1pp (Windows)**, and 9 of 16 corpora bit-identical across all three. That pre-gate hybrid
read **79.0% [78.2–79.2]** against the engine's 81.4% [81.4–81.4] at 13,179 tokens/1k — 2.4pp
behind, beyond the 0.50pp noise band. A post-processor fix kept the closing punctuation of a
digit token (`boot (command <*>)`), moving HPC 62.4 → 75.3 and the full run on `2c8dc68` to
**79.2% FTA / 87.1% PA / 96.2% GA** at 13,360 tokens/1k. The literal gate and review removal
then moved it to **81.6% / 90.2% / 96.4% at 9,438 tokens/1k**; that change is +3.9pp against the
noise floor. The confirmation has since been run: the `repeat=3` on commit `757c7ca` (RQ6 section
above) reads the hybrid at **82.04% FTA**, ahead of the engine's 81.76% by +0.28pp beyond the
0.017pp noise band.

The same three columns against token cost, including the deterministic engine at zero tokens,
the hybrid at 9,438 tokens/1k, and the published reference points (LILAC, LogPPT, UniParser,
Drain, AEL):

![Accuracy versus token cost — template F1](./assets/hybrid.svg)

![Accuracy versus token cost — grouping accuracy](./assets/hybrid.ga.svg)

![Accuracy versus token cost — parsing accuracy](./assets/hybrid.pa.svg)

### Semantic position adjudication: the probe passes, the selector does not

The prize list left one legitimate lever: instead of asking a model to rewrite a whole
template (measured at +0.12pp inside the noise band for +42.6% tokens), ask it one question
per token — constant event text, or variable value? `IPositionAdjudicator` in core defines the
contract, `OpenAICompatibleProvider` implements it with structured-output JSON and a text
fallback, and `pnpm semantic-judge` (workflow dispatch `experiment=semantic-position`) applies
the answers to the aligned wrong template families and prices the result. Every run is
`deepseek/deepseek-chat`, 16 corpora, `repeat=3`, temperature 0.

| Selector                                                      |           Families sent |  14-corpus FTA before → after |                       Δ |                 16-corpus FTA |               PA (14) | tok/run |  $/run | clears 83.5 |
| ------------------------------------------------------------- | ----------------------: | ----------------------------: | ----------------------: | ----------------------------: | --------------------: | ------: | -----: | :---------: |
| probe (oracle-selected wrong families, run `49843044452`)     |                      97 |             82.94 → **83.88** |             **+0.94pp** |                 81.76 → 82.58 |         90.41 → 90.47 |  10,205 | 0.0037 |     yes     |
| blind (all aligned templates, run `49845129324`)              |                     677 |         82.94 → 82.91 / 82.86 |         −0.03 / −0.08pp |         81.76 → 81.55 / 81.66 | 90.41 → 89.93 / 89.88 |  55,792 | 0.0203 |     no      |
| rare (≤3-member templates, run `49847564431`)                 |                     455 | 82.94 → 82.91 / 82.86 / 82.91 | −0.03 / −0.08 / −0.03pp | 81.76 → 81.52 / 81.48 / 81.52 |         90.41 → 90.37 |  35,277 | 0.0131 |     no      |
| convention (whole-corpus audit, run `49956516916`, 4 corpora) | 577 audited / 21 edited |                79.82 → 81.26† |                +1.44pp† |                76.92 → 77.57† |        92.45 → 91.87† |   8,312 | 0.0026 |     no      |

**The probe clears the decision bar**: with the wrong families supplied, position-level
judges lift macro FTA +0.94pp on the 14-corpus denominator and +0.82pp on all sixteen, with
all three runs bit-identical (14-corpus 83.8764% / PA 90.4750% / GA 97.0143%) and no corpus
lower. Per-corpus gains on the probe: OpenSSH +3.85pp (88.46 → 92.31), Thunderbird +3.32
(66.45 → 69.77), Hadoop +2.72 (76.92 → 79.65), HPC +2.08 (83.33 → 85.42), Linux +0.86
(77.59 → 78.45), Mac +0.30 (67.67 → 67.97); 35 of 97 families changed, 60 of 32,000 lines.
That leaves 0.52pp to the supervised SemanticLog 84.4 — but only if candidate families are
known, and the oracle is what supplied them.

**Without the oracle the selectors lose.** Blind adjudication (all 677 reconstructable
families) edited correct templates as well as wrong ones: it gained HPC +2.08 and OpenSSH
+3.85 but lost Mac −2.21, Android −2.92, Thunderbird −2.23, Hadoop −0.85 and BGL −0.84.
Restricting to low-evidence templates seen at most three times (455 families) still lost
−0.03/−0.08pp on 14 corpora and −0.24/−0.28pp on all sixteen: gains on HPC and OpenSSH and
Linux did not cover Hadoop −3.47, Thunderbird −2.90, Windows −2.02 and Android −1.36. The
bottleneck is **selection**, not adjudication: a template that looks plausible carries no
signal that says it is wrong, and at 35–56k tokens per pass both selectors also cost 3.5–5.5×
the probe.

The decision rule recorded in doc 78 therefore triggers the frozen path: **the zero-token
engine stays the shipped default (82.99% after the trailing-period IP fix, doc 85), no semantic
stage enters the shipped pipeline, and paper writing is deferred until the product is fully SOTA
and published on npm**. The contract and the probe remain in the repository as an optional
provider capability and reproducible measurement; the shipped default is unchanged and the
sixteen deterministic corpora are bit-identical.

† Evaluated on the four dispatched corpora (`HPC,Mac,OpenSSH,Android`, 8,000 lines); the 14-corpus
column averages their three shared-denominator corpora (HPC, Mac, OpenSSH). The whole-corpus
audit nominates suspicious families first (`ICorpusConventionAuditor`), then adjudicates their
positions — 9 calls, 8,312 tokens, $0.0026. It fixed two small families (HPC +2.08pp, OpenSSH
+3.85pp) and broke two (Mac −1.61pp, Android −1.75pp): line-level PA fell 1.25pp on the four
corpora and macro GA fell 0.21pp, with Mac PA 78.6 → 76.75 and Android PA 85.1 → 81.75 as the
audit re-masked families that were already exact. Extrapolated to the full 14-corpus / 16-corpus denominators
this is 83.30% / 81.96% FTA — still under the 83.5% bar — so the selector is rejected and the
semantic layer stays frozen; the audit is pre-registered as the last oracle-free selection path
(doc 83).

**A stronger selector model over-edits rather than selects.** The blind selector was re-run on
four corpora (`HPC,OpenSSH,Mac,Android`) with `deepseek-reasoner` (run `49948050135`, batch 6,
43 calls, 108,436 tokens, $0.1921). It fixed the same small families the chat model fixed (HPC
+2.08pp, OpenSSH +3.85pp) and rewrote broad correct families (Mac −7.64pp, Android −7.27pp). The
artefact now records every changed family (`edits`: original template, validated variable
positions, changed lines, rebuilt templates). Of the **67** edited families, **5** improved a
family, **20** were neutral and **42** turned an exact template into a semantically plausible but
different one; every one of the **8** edits that turned a `\<*>` back into a literal was neutral or
harmful. Selection is therefore not a model-strength problem: the oracle-free signal that an
already-exact template is wrong is absent from the template and its member lines, and a
reasoning model produces more editorial changes without producing better ones.

### When the ceiling lost on parsing accuracy, the gate was too narrow

The ceiling is a bound, so it may only equal or exceed the engine. On FTA it did, on all
sixteen corpora. On parsing accuracy it did not, on two:

| Corpus  | engine PA | oracle PA |    Δ | engine GA | oracle GA |    Δ |
| ------- | --------: | --------: | ---: | --------: | --------: | ---: |
| HPC     |      94.5 |      90.8 | −3.7 |      95.0 |      90.5 | −4.5 |
| Android |      85.1 |      81.7 | −3.4 |      90.1 |      85.3 | −4.8 |

Handing the pipeline the corpus's own annotation and getting a _worse_ parse is a control-plane
defect by construction — the answer is correct by definition — and the macro average hid it
because both corpora still gained FTA. Three writes were responsible, all of them reachable
only through the model path:

- **An answer was applied to a cluster it was not asked about.** HPC's two fan-speed events
  differ in one position (`****` against a number). Each was asked its own question and each
  answer was correct; the numeric answer then _matched_ the `****` cluster, and per-cluster
  adoption widened that cluster onto it. Adoption now carries the set of clusters that
  contributed a sample, and a cluster outside that set may only be adopted as a duplicate.
- **A sibling's answer could open a token the masker refused to call a value.** `****` carries
  no word character, so widening it is not a refinement but an erasure of the only literal that
  separates the two events. A literal that _could_ be a value (`ready`, `blk_7`) is still
  widened by a sibling's answer — that is what refinement means.
- **A merge manufactured a wildcard out of two different literals.** `getTasks:` and
  `getRunningAppProcesses:` are 5/6 identical, so `decide` reads them as one event and the union
  flattened both to `<*>`: 118 Android lines lost the method name their annotation keeps. A merge
  may reconcile a value with a placeholder; two spellings are two events.

A fourth defect was narrower and older: `java.net.NoRouteToHostException` and
`java.io.IOException` were typed as hosts because `net` and `io` are real suffixes, so the repair
erased a class name in 15 gold positions. A dotted name that continues with a capitalised segment
is an identifier chain — no host is written that way.

With the four narrowed, the ceiling read **89.56% FTA / 91.30% PA / 97.07% GA**, no corpus below
the engine on any of the five metrics, and `pnpm verify:ceiling` now compares all five: FTA alone
passed every one of these defects. The literal gate in the next section lowers the ceiling again
to **85.45% FTA / 90.79% PA / 97.04% GA** because the oracle itself widens literals the gate
refuses; removing template review moved it by 0.04pp.

### The last nine answers the repairs rewrote

`benchmark/postprocess-ablation.ts` hands every corpus line's own annotation to
`PostProcessor.correct` with siblings as evidence: anything that comes back changed is a rule
firing on a perfect answer. After the adoption fixes it still rewrote nine distinct annotations,
in five shapes, each a rule speaking about a token shape it cannot know:

| Shape                                                  | Rule                  | Measured evidence                                                                                                    | Narrowed to                                                                     |
| ------------------------------------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `http://wiki.apache.org/…`, `https://www.google.com/…` | hostname + path       | of 117 raw-line URL tokens the annotation keeps 6 literal and masks 111 as one value, never splitting host from path | a URL token is one value; do not type inside it                                 |
| `(0/0),`, `(v001`                                      | digit exclusion       | all 17 gold tokens DG fired on start with `(` — the bracket is structure                                             | DG speaks only about a token that starts with a digit                           |
| `ComponentInfo{<*><*>.<*>}`, `<*>:<*><*>`              | consecutive variables | all 15 gold tokens containing `<*><*>` carry punctuation                                                             | CV collapses only a token made of nothing but placeholders                      |
| `Core: <*>\cbscore.dll`                                | path                  | a separator glued to a placeholder belongs to the masked value                                                       | a path may not start directly after `>`                                         |
| `(bhcompile@bugs.build.redhat.com)`                    | email + hostname      | the only raw-line email the corpora keep literal is a parenthesised attribution                                      | an email inside a bracketed token, and a host inside an address, are left alone |

`postprocess-ablation` now reports **0 annotations changed across all sixteen corpora** (556
before the repairs were narrowed, 10 after the adoption fixes). The ceiling moved the last
0.08pp to **89.64% FTA / 91.32% PA / 97.07% GA**; engine figures are unchanged and the sixteen
corpora bit-identical.

### A model may only widen a literal it can license

Reading the model's raw answers on four corpora (`inspect-wrong.yml`, `deepseek-chat`) showed the
hybrid was not mainly erasing the wrong token inside a value: it was erasing **words**. The model
answered `overlap:<*>` for `overlap:false` on 52 lines, `ret:<*>` for `ret:false` on 33, rewrote
`com.apple.<*>: scheduler_evaluate_activity` on 166 Mac lines (turning an event _name_ into a
wildcard), folded Windows' `Ending TrustedInstaller initialization.` into `<*> TrustedInstaller
<*>.`, and folded `com.<*>` prefixes away across traces. All of those are widenings of literals
the masking chain deliberately leaves alone, and `isWidening` alone only checked the partial order
of placeholders.

The control plane now takes a **literal gate**: when a model answer widens a token, every literal
character run that the widening erases must either be rewritten by the masking chain (it _is_ a
value the masker would replace) or contain a digit. Boolean words, event names and package prefixes
fail both tests and the widening is refused; the template keeps its literal. The same gate applies
to per-cluster adoption and merge widening — including the registered template a merge rewrites,
which is outside the partition's evidence; a framed placeholder (`port:<*>`) is reconciled with
the literal it generalises through the generality order so a valid widening is not dropped as a
conflicting second literal. The same framed-placeholder extension closes three further gaps: the
collision check and the unsampled-cluster symbolic check now read a placeholder anywhere inside a
token (`port:<*>` collides with a sibling's `port:12345`; `<*><*>` may not open `****`), and a
typed placeholder must satisfy its compiled strict pattern on the literal it replaces
(`port:<NUM>` covers `12345`, not `a1`).

Fixing the gate exposed a second defect in the generality order itself. `isAtLeastAsGeneralToken`
tested `tokenPattern(proposed)` against the _template text_ of `current`, so `<*>>.` could match
`<*>.` by reading `<*` as a value and `>` as the literal, accepting a proposal **narrower** than
the template on 20 Mac lines (`<ISBindingImageDescriptor: <*>>.`) and 5 more in the same family.
The comparison now builds a concrete witness for `current` — every valid placeholder replaced by a
private-use character — before applying the proposed pattern.

Replayed against the same recorded answers on the four corpora, the gate turns macro FTA from
**72.5% to 78.7%** and PA from **81.5% to 90.1%** (Mac 60.6 → 67.2, Windows 72.9 → 78.8, Android
55.0 → 68.6, HDFS 100.0), with grouping essentially flat. The price is visible in the ceiling: the
oracle also widens `true`/`false` (HealthApp) and `root` (Thunderbird), which the gate now refuses,
so `engine+oracle` moves from 89.64 to **85.45% FTA / 90.79% PA / 97.04% GA** (PTA 86.31, RTA
84.70). Applying the same literal gate to _unsampled_ clusters (Thunderbird only) moved it once
more to 85.31% FTA / 90.77% PA / 97.02% GA; the digit-name vocabulary below then added HPC's
91 lines and the bound reads **85.59% FTA / 91.06% PA / 97.30% GA** (PTA 86.24, RTA 85.06), and
the keyed bracket-frame rule added Mac's 28 lines for **85.62% FTA / 91.14% PA / 97.39% GA**
(PTA 86.27, RTA 85.10). Complete-evidence narrowing lifts that bound to **87.13% FTA / 91.67% PA /
97.55% GA** (PTA 87.81, RTA 86.59) only when its opt-in switch is on; it ships off after a
2.15pp regression on a real model.
`pnpm verify:ceiling` still holds on all sixteen corpora on all five metrics.

## Ablation

`benchmark/systems.ts` defines one system per mechanism state, and `benchmark/ablation.ts`
turns the deltas into a verdict:

| Verdict     | Means                                                      |
| ----------- | ---------------------------------------------------------- |
| `helps`     | removing the mechanism lowers FTA beyond the noise floor   |
| `neutral`   | the delta is inside the noise floor                        |
| `hurts`     | removing the mechanism _raises_ FTA                        |
| `removable` | the mechanism contributes nothing; the code may be deleted |

Only `removable` authorises deletion. That rule is not decoration: a regex-based refinement
stage measured exactly zero on all 16 corpora (its guard turned it into a no-op; without the
guard it cost 6.8pp of macro PA), and it was removed rather than documented as a feature.

### What the macro average hides: rare groups

Every number above is line-weighted, and Loghub-2.0 is long-tailed: a few templates own
almost every line while a large tail of templates owns a handful. TRAIL/TAILOR (arXiv
2609.25261) defines a **rare group** as an oracle template with fewer than five instances
and shows that parsers degrade sharply on exactly those events — the operationally
interesting ones — while the macro average stays healthy. `benchmark/rare-group.ts`
applies the same TA-Eval-Rep metrics to the two strata, changing no template and spending
no tokens:

```
npx tsx benchmark/rare-group.ts --systems engine --datasets all \
  --json benchmark/results/rare-group.json --md benchmark/results/rare-group.md
```

The engine reads **FTA 98.38% on rare oracle groups versus 100.00% on frequent ones — a
1.62pp gap** that the published 99.16% macro hides. The rare macro covers the 15 corpora
that contain a rare group; Apache has none and is excluded rather than averaged in as
zero. There are 906 rare templates (66.5% of all 1,362) but only 1,386 rare lines (4.33%
of 32,000); extremes such as HPC (rare 85.71% vs frequent 100.00%) and Mac (rare 96.84%
vs frequent 100.00%) sit entirely under the headline number. All 21 lines the engine
still gets wrong are rare-group lines (0 frequent), and none of those is reachable under a
one-wildcard-per-token reading (two are corpus annotation conflicts), so the long tail owns the
residue and the residue sits on the annotation ceiling.
This is a measurement dimension, not a new score: `rare.totalLines +
frequent.totalLines === overall.totalLines`, and the `overall` block equals
`computeTemplateMetrics` on the unstratified input. The report is produced in the
zero-token `deterministic` stage of the SOTA workflow and shipped in the
`sota-deterministic` artifact.

For the augmentation itself, the library exposes `augmentRareGroup` (rule-based,
zero-token, opt-in): it derives same-category, same-width alternative values (numbers,
IPs, hex ids) from a rare group's own lines, changing exactly one value per synthetic
line so the surrounding template is byte-identical. Over the 906 rare groups it produces
3,386 synthetic lines of which **95.4% strictly match their oracle template**; the
refusals are value shapes a `<*>` matcher reads narrowly, not broken frames. A rule that
naively advanced every digit was rejected after it rewrote version constants
(`hadoop-metrics2`, `HttpServer3`) and dropped preservation to 92.8%. The augmenter is a
pure function and is off by default: a per-line engine such as Drain has no candidate
pool to enrich, and feeding the variants to a batch LLM parser would spend tokens for a
stratum that is 4.33% of lines — so it is a library capability, not a shipped pipeline
stage.

### What the parsing-accuracy taxonomy bought

`benchmark/pa-diagnosis.ts` explains every line whose template is wrong, and the explanation is
actionable rather than descriptive:

| Kind         | Wrong lines at 63.3% PA | Now | Reading                                                       |
| ------------ | ----------------------: | --: | ------------------------------------------------------------- |
| `shape`      |                   3,180 |  16 | the value spans several whitespace tokens; no threshold helps |
| `over-mask`  |                   5,300 |   0 | a literal the event keeps was replaced by a wildcard          |
| `literal`    |                   2,216 |   5 | two aligned literals disagree                                 |
| `under-mask` |                   1,043 |   0 | a value was kept as a literal                                 |
| **total**    |                  11,739 |  21 | out of 32,000 scored lines                                    |

One behaviour used to sit outside this taxonomy and no longer does: `match()` returned `null`
for 33 of 32,000 lines the batch had just parsed (31 Android, 2 Linux). Both defects were in
the matchers, not in the templates — the data plane's matcher counts a wildcard position as a
parameter only when the token is exactly `<*>`, so a token that carries a placeholder inside it
(`<*>,`, `tag="<*>"`) is compared as literal text with the value; and the registry filed a
template under a first token that carried a placeholder, a key no line ever asks for. Structure
now answers the first (`pipeline/ShapeMemory.ts`) and the key no longer claims more than it
knows, leaving **0 failures and 2 unmatched**, with GA, PA and FTA unchanged — the matchers
became consistent with the templates without a template changing.

The 2 remaining lines are not a matcher gap. Frame completion narrows a wildcard from a
bounded sample, and in two Linux clusters the narrowed frame (`(uid=<*>)`, `rhost=<*>`) does
not admit every member the cluster holds (`LOGIN(uid=0)`, `rhost=`), so the template denies a
line it was built from. Refusing to narrow on a single observation was measured and rejected:
it fixes one of the two lines and costs 2.0pp of parsing accuracy, because the value Drain
widened on is usually outside the sample and the observed frame is still the right one.

Buckets move as the taxonomy gets more honest, and two moves are worth reading. Event separation
turned silent grouping errors into visible `under-mask` lines, so that bucket grew before it fell;
and `COMPOSITE_ID` plus the comma-joined address run (doc 27) took it from 1,252 to 271 while
`over-mask` rose 64 lines, because normalising an id deleted the only token that told
`TaskAttempt`'s event from `Task`'s. The total fell 6,338 → 5,391 across those two changes.

Two mechanisms produced that, both deterministic and both measured one at a time:

| Mechanism                                              | What it does                                                                                                                                                                                                                                                                                                                                                                                     | Δ macro                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Frame completion** (`templating/TemplateFrame.ts`)   | when a token position is wildcarded, keep the literal frame every observation shares — `rhost=<IP>` + `rhost=<HOSTNAME>` → `rhost=<*>`, `<IP>,` → `<*>,`, `(<IP>)` → `(<*>)`                                                                                                                                                                                                                     | PA 63.8 → 67.4, FTA 68.1 → 68.2, GA flat                                                                                                                                                                                                                                                         |
| **`BRACKET_ID` mask**                                  | mask the identifier _inside_ square brackets with zero-width boundaries, so `[Thunderbird_A8]` becomes `[<BRACKET_ID>]` and reads as `[<*>]` — the brackets survive, the value does not                                                                                                                                                                                                          | PA 67.4 → 72.4, FTA 68.2 → 68.8, no corpus lower                                                                                                                                                                                                                                                 |
| **Param binning**                                      | drain-ts's root-layer param-count binning, off by default upstream                                                                                                                                                                                                                                                                                                                               | FTA +0.7 (Proxifier +7.4, OpenStack −0.9)                                                                                                                                                                                                                                                        |
| **`HYPHEN_HOST` mask**                                 | a node name with no domain (`msra-sa-41`, `mesos-slave-07`) is one value when it stands in an address position, so 623 `literal` lines stop being literals                                                                                                                                                                                                                                       | PA 72.4 → 74.4, FTA 68.8 → 69.0, Hadoop PA 35.3 → 66.4                                                                                                                                                                                                                                           |
| **Asymmetric evidence** (`consolidate()`)              | one dissenting line cannot generalize a position the other members agree on — `WindowsUpdateAgent.` ×608 against `SPP.` ×1 — and one closed vocabulary may be separated even when another position varies, as long as that other position is _open_ (52 user names) rather than a second vocabulary                                                                                              | PA 83.5 → 85.8, GA 86.4 → 88.7, Windows GA 69.5 → **99.9**, OpenSSH PA 92.8 → 99.2, no corpus lower                                                                                                                                                                                              |
| **Structural literal** (`consolidate()`)               | a minority of two is a vocabulary when the majority spelling is a literal some other event keeps at that position — the log has already declared it text, so the repetition floor's job is done                                                                                                                                                                                                  | GA 91.7 → 94.8, FTA 75.3 → 76.3, Proxifier GA 51.2 → 99.0, no corpus lower on GA                                                                                                                                                                                                                 |
| **Adjacent outlier** (`consolidate()`)                 | a single sighting is a second event when its literal skeleton _contains_ the majority's (`LOGIN(uid=<NUM>)` ⊃ `(uid=<NUM>)`, `rhost=` ⊂ `rhost=<IP>`)                                                                                                                                                                                                                                            | GA 94.8 → 95.2, FTA 76.3 → 76.4, Linux GA 69.2 → 75.3                                                                                                                                                                                                                                            |
| **`LOGGER` mask**                                      | a subsystem id at the logger position is `com.<vendor>.` plus an all-lower-case entity, and the vendor is the namespace the event is filed under: `com.apple.icloud.fmfd.heartbeat:` → `com.apple.<*>:` — capitalised entities belong to `NAMESPACE`, and a bare one to `HOSTNAME`                                                                                                               | Mac PA 61.1 → 64.3, macro PA 85.8 → 86.0, GA and FTA flat, no other corpus matches the rule                                                                                                                                                                                                      |
| **Event separation** (`consolidate()`)                 | a wildcard over a small vocabulary of _unmasked_ literals is a discriminator, not a value: the position is the only one that varies, so each spelling gets its own template                                                                                                                                                                                                                      | PA 74.4 → 78.1, FTA 69.0 → 71.1, OpenStack FTA 67.5 → 92.0, no corpus lower                                                                                                                                                                                                                      |
| **`HTTP_TARGET` mask**                                 | `"GET /v2/… HTTP/1.1"` is one value plus a literal method; masking the span keeps `"GET` and binds target to protocol                                                                                                                                                                                                                                                                            | PA ±0.0, FTA +0.1, and it is a precondition for event separation on request lines                                                                                                                                                                                                                |
| **Key frame keeps its closing literal** (`keyFrame()`) | a token that Drain widened is reassembled as `key + <*> + closing literal` when every observation shares the literal — `(uid=<*>)` instead of `(uid=<*>` — and a remainder carrying another placeholder is a value with internal structure, so the frame is the key alone (`rhost=<*>`)                                                                                                          | PA 79.8 → 80.2, Linux PA 40.2 → 46.3, OpenSSH held at 92.8, no corpus lower                                                                                                                                                                                                                      |
| **Trailing list separator** (`punctuationFrame()`)     | when every observation at a wildcarded position ends with the same `,` or `;`, that separator is structure and stays outside the wildcard — `package: <*>`,` — while a run that touches a placeholder is trimmed back to the delimiter after it                                                                                                                                                  | PA 78.1 → 79.8, FTA 71.1 → 71.3, FGA 84.7 → 85.0, Windows PA 40.2 → 68.1, no corpus lower                                                                                                                                                                                                        |
| **`MAC` mask**                                         | a hardware address is one value: six or more colon-separated pairs, claimed before `HEX` and `NUM` so no pair is left literal                                                                                                                                                                                                                                                                    | GA 95.56 → 95.61, PA 86.52 → 86.62, FTA 76.80 → 76.99, Thunderbird PA +1.55 / FTA +2.92                                                                                                                                                                                                          |
| **`BYTE_AMOUNT` mask**                                 | digits with the unit glued on are one value (`64172MB`), claimed immediately before the `NUM` rule that must refuse them                                                                                                                                                                                                                                                                         | PA 86.62 → 86.68, FTA 76.99 → 77.24, OpenStack PA +0.75 / FTA +2.33                                                                                                                                                                                                                              |
| **`URI` mask**                                         | everything after `scheme://` is one value; a bare address keeps its own reading                                                                                                                                                                                                                                                                                                                  | PA 86.68 → 86.80 (with the frame rung), FTA 77.24 → 78.03, Spark PA +3.80 / FTA +9.09                                                                                                                                                                                                            |
| **Measured quantity** (`consolidate()` + `<+>`)        | a number followed by a unit is one value when the members spell the unit differently — `5.2 KB` against `93.0 B` — and a unit every member shares stays literal text, which is what keeps OpenStack's `memory <*> MB` intact                                                                                                                                                                     | PA 86.06 → 86.52, GA 95.09 → 95.56, FTA 76.48 → 76.80, Spark PA 88.1 → 95.5, fifteen corpora bit-identical                                                                                                                                                                                       |
| **Framed run** (`RunTemplate`)                         | a run placeholder may carry the punctuation of the token it absorbed — `<+>,` — so a template narrower than its line still reads its line back and renders the annotation's `<*>,`                                                                                                                                                                                                               | precondition for the row above; self-consistency stays at 0 failures                                                                                                                                                                                                                             |
| **`COMPOSITE_ID` mask**                                | a scheduler entity id (`attempt_…_m_…`, `container_…`, `application_…`, `task_…`, `rdd_…`) is one value: the kind is its type, not the event's wording, and the oracle collapses the whole token 879 times out of 880 (`broadcast_…` joined the list in this release)                                                                                                                            | PA 80.2 → 82.5, FTA 71.3 → 73.4, Hadoop PA 66.4 → 85.2, Spark PA 70.0 → 88.1, no corpus lower                                                                                                                                                                                                    |
| **`NAMESPACE` mask**                                   | a bundle id is `com.<vendor>.` plus the value: the vendor is the namespace the event is filed under and the entity is the value. Case decides what the token is — a Java package path is lower-case in its third label, a bundle id is not — and a three-label token is the whole value, so the entity must carry two labels                                                                     | Mac PA 55.9 → 60.9, GA and FTA flat, macro PA 83.15 → 83.47, no corpus lower                                                                                                                                                                                                                     |
| **`SEQUENCE` mask**                                    | eight or more tokens sharing a `letters+digits` prefix are one value — a list is a field, not wording — which turns Thunderbird's 123-token resolution failure into the single `<*>` its oracle writes                                                                                                                                                                                           | PA 87.09 → 87.20, PTA 78.15 → 78.84, FTA 78.43 → 78.85, Thunderbird PA 88.6 → 90.3 / FTA 56.6 → 63.1                                                                                                                                                                                             |
| **`USER` mask**                                        | the name in `for user <name>` is a value: three corpora write the phrase and all three annotate `for user <*>` (291 lines), while the name is the one token that varies inside the cluster — so Linux either wildcards it or splits the family per user. The guard is the phrase: `user=` is _not_ included, because `tty=ssh` and `user=root` are event text where OpenSSH and Linux write them | PA 87.95 → 88.09, FTA 78.93 → 79.50, Thunderbird PA 90.3 → 92.5, OpenSSH FTA 80.8 → 88.5, thirteen corpora bit-identical                                                                                                                                                                         |
| **`NUMBER_LIST` mask**                                 | a `#`-joined list of numbers after an unspaced `key=` is one field, not a number and a separator: HealthApp writes six numbers where its annotation has one wildcard, and no six-token template can ever equal `<*>`                                                                                                                                                                             | PA 87.20 → 87.95, FTA 78.85 → 78.93, HealthApp PA 86.2 → 98.3 / FTA 78.7 → 80.0, fifteen corpora bit-identical                                                                                                                                                                                   |
| **Sibling vocabulary** (`generalizeSiblings()`)        | a family of one- or two-line spellings of one sentence is a field the masker missed, so the templates merge into the one event the annotation writes (`removing chargen` / `removing daytime` → `removing <*>`)                                                                                                                                                                                  | GA 95.61 → 95.66, PA 87.04 → 87.09, FTA 78.03 → 78.43, Zookeeper FTA 82.4 → 86.6, Thunderbird +0.8/+0.8/+2.4                                                                                                                                                                                     |
| **`IP` reads a comma-joined run as one value**         | a proxy writes client and forwarder in one field (`10.11.21.132,10.11.10.1`), the annotation writes one `<*>`, and masking each address separately made two spellings of one event that Drain then merged into the wrong shape                                                                                                                                                                   | PA 82.5 → 83.2, GA 83.5 → 86.4, OpenStack GA 53.4 → 100.0 on 208 lines, no corpus lower                                                                                                                                                                                                          |
| **`QUALIFIER` mask**                                   | a `Qualifier::name` pair is two tokens, and the qualifier is a value when it carries a digit: `AirPort_Brcm43xx::syncPowerState` → `<*>::syncPowerState`. The digit is the same signal every other value rule reads, applied to the one token shape they could not reach — punctuation inside an identifier disqualified it from all of them at once                                             | PA 89.9031 → 90.2187, FTA 81.2889 → 81.4395, Mac PA 72.15 → 77.20 / FTA 64.76 → 67.17; a census of the sixteen slices finds the rule touching **157 lines, all in Mac** — the same 157 doc 43 counted as wanting the reading, which is why the other fifteen are bit-identical rather than lucky |

**Every number above is scored through one abstraction.** That used to be an assumption rather than a
test: the pipeline abstracts a template with the vocabulary implied by its configured chain, while
`toAbstractTemplate` — the public helper, and what `templateIdentity` exports — reads a hand-kept
list. A new rule that forgot to register read 67.17 on one path and 64.76 on the other for the same
corpus. The list is now checked against the chain in both directions (membership and behaviour), and
`benchmark/masking-ablation.ts`, which scores through the public helper, reproduces the harness that
publishes the number. That agreement is asserted rather than assumed: `pnpm verify:masking` compares
the ablation's `full` variant against the `engine` row of `deterministic.json` on every corpus and
all six macro metrics.

Candidates that were measured and rejected, with the numbers kept so they are not retried:

- **Class scope as a value, in the broad form** (any `Qualifier::name`): 157 Mac lines want that
  reading, and the identifier before `::` was masked for exactly that shape. Measured: Mac PA
  64.35 → 58.50, FTA 61.33 → 57.36, Windows FTA 78.79 → 76.77, macro PA 87.95 → 87.58. The cause is
  a contradiction inside one corpus: `AppleCamIn::systemWakeCall` (56 lines) is annotated with its
  class **kept** while `AirPort_Brcm43xx::powerChange` (12–17 lines per family) is annotated with
  the class masked. Masking it flipped 188 right lines to wrong and 71 the other way.
  **The refusal was of the broad rule, and the same 188 lines name the discriminator they were
  missing:** every qualifier the annotation masks carries a digit (`AirPort_Brcm43xx`,
  `IO80211AWDLPeerManager`, `AppleThunderboltNHIType2`, `nw_nat64_…`) and every one it keeps does
  not (`CCFile`, `AppleCamIn`, `IOPMPowerSource`, `tcp_connection_tls_session_callback_imp`). The
  narrow reading — digit required, position required to be a qualifier — is the `QUALIFIER` row
  above: Mac PA 72.15 → 77.20 with the fifteen other corpora bit-identical, where the broad form
  lost 5.85pp on the same corpus. The same digit test applied _outside_ the qualifier position is
  the outright failure in the next bullet, which is why position and spelling are both required.
- **A digit anywhere makes an identifier a value** (the digit test without the qualifier
  position): `nw_nat64_post_new_ifstate` → `<*>` is right on 15 Mac lines, and the same rule masks
  every version, build tag and protocol name the annotation keeps. Measured over the same sixteen
  corpora: macro GA 96.3625 → 92.3219, PA 89.9031 → 82.5031, FTA 81.2889 → 72.7399 — Apache PA
  100.0 → 57.6, OpenSSH 99.8 → 73.7, Proxifier FTA 77.8 → 25.5. Two lines of it are worth having
  and the position is what separates them from the other 12,000; the `QUALIFIER` rule is that
  position and nothing more.
- **A blanket `key=value` field rule** (any value holding a punctuation is one value). It buys the
  largest grouping jump measured so far — GA 95.66 → 97.05, Linux alone +18.6 — and loses parsing
  to pay for it: PA 87.20 → 86.33, FTA 78.85 → 79.00, Linux −16.50 (a pure cluster makes
  `user=root` a literal, and the old template had been accidentally right), Android −9.90 (its
  annotation keeps `ready=true` and `force=false` as event text), HealthApp +12.35. The
  unrestricted form — no punctuation required — is worse still: PA 83.93, FTA 77.67, OpenSSH −25.10.
  What shipped is the `#`-list only — see _A field is not a token_.

- **Partial separation** (separate the spellings that clear the floor, leave the rare one on the
  wildcard). HPC motivated it: its interface name is spelled 45, 44 and 2 times, the floor refuses
  the position, and the pair that clears it is worth **+4.5pp GA / +4.5pp PA on that corpus**. It
  was rejected on the measurement — GA 95.66 → 93.88, PA 87.09 → 85.48, FTA 78.44 → 77.58, because
  the shape it separates is not HPC's alone: OpenSSH's failed-user field (−19.1pp GA), Linux's
  `session closed for user cyrus|news|test` (−6.2) and Zookeeper's `timeout of 10000ms` (−2.0) are
  _values_ with repeating spellings, and a coverage gate (share of the cluster the separated
  spellings account for) does not tell them apart: OpenSSH's 999-line event is 96% explained by the
  spellings that clear the floor. The all-or-nothing floor is the correct policy, and HPC's 91 lines
  are the price of a corpus whose annotation keeps a field that four others mask.

- **Punctuation-only skeletons** (`<*>:<*>` from `lifetime 00:02`): +28.3pp PA on Thunderbird,
  but −1.5pp FTA on Proxifier, because `<*>:<*>` describes the _shape_ of a value rather than
  text the event spells out. The rule now requires exactly one placeholder, which keeps the
  first and refuses the second.
- **Skeleton-based discriminator** (`(uid=<NUM>)` vs `LOGIN(uid=<NUM>)` counted as a structural
  split): PA 78.1 → 78.0 (Mac −0.1), no corpus gaining, and the Linux family it targeted stayed put
  because a second position (the user name) varies at the same time. Reverted.
- **Key-frame suffix preservation** (`(uid=<NUM>)` → `(uid=<*>)` instead of `(uid=<*>`): the shape
  is right and it was still rejected on the measurement — PA 78.1 → 77.2 with OpenSSH 73.1 → 69.2
  and no corpus gaining, not even Linux, whose 911 `shape` lines are unwinnable for a different
  reason (see the Linux ceiling above). The 122 lines it would have fixed sit in a cluster with a
  minority member of a different shape, so enrichment is refused before the suffix matters.
- **Event separation without the per-value repetition floor**: Windows FTA 73.5 → 76.8 and
  Proxifier 44.4 → 51.9, but OpenSSH −4.1, Zookeeper −2.8, Linux −1.8, Thunderbird −1.4 and
  Hadoop −1.2, for +0.2pp of macro FTA. A few large families traded for many small ones, so the
  floor stayed. (Re-measured today on the current code: Linux PA 46.2 → 40.1, because
  `session closed for user cyrus/news/test/root` is four spellings, one of which is a singleton,
  and splitting it costs 122 of its 123 lines. What ships is the _narrow_ form — a two-spelling
  position where the minority is exactly one line — which this measurement does not touch.)
- **A dominant literal waives that floor** (one value holding ≥90% of a cluster, e.g. 608 ×
  `WindowsUpdateAgent.` against 1 × `SPP.`): Windows PA 40.2 → 98.6 and FTA 75.5 → 78.8 — the
  largest single-corpus gain measured so far — and rejected as written, because it also fired on
  `rhost=<IP>` ×383 against `rhost=<HOSTNAME>` ×1: OpenSSH PA 92.8 → 73.7 (−19.1pp), Zookeeper
  98.8 → 96.8, HPC 94.5 → 93.8, macro FTA −0.8 and GA −1.2. The diagnosis was not that the idea
  is wrong but that **a token carrying a placeholder is a value**, and that is the guard the
  shipped rule carries: it separates only a placeholder-free, one-line minority at a two-spelling
  position. With the guard, the same Windows gain arrives with OpenSSH at 99.2 and no corpus
  lower (see _Asymmetric evidence_ above).
- **A key frame that refuses the literal after its value** (the first version of the rule
  above): `(uid=<*>)` came back as a bare `<*>`, which cost OpenSSH 19.2pp of PA on its
  384-line `rhost=` family, because `rhost=<IP>.dynamic-<HOSTNAME>` is a value with internal
  structure rather than a key over a literal tail. Keeping the key and dropping the tail is
  the correct half of that trade; keeping neither is not.
- **`:` and closing brackets as trailing delimiters**, i.e. `A:<NUM>` → `<*>:`, `X]` → `<*>]`:
  Thunderbird GA 96.0 → 94.9, PA −0.5, FTA −1.0, and Proxifier FTA 44.4 → 42.9. There those
  characters belong to the value's shape rather than to the line's structure, so the delimiter
  set stays at the two list separators.
- **Hyphenated lowercase hostnames** (`msra-sa-41` → `<HOSTNAME>`) firing on every `a-b` token:
  −6.2pp macro FTA, because it destroys Proxifier (44.4 → 22.6) and OpenStack (67.5 → 25.8).
  The shipped rule keeps the hyphen _and_ a numeric last segment _and_ an address position;
  each of the three guards was measured on its own, and the widening that dropped any one of
  them cost BGL −5.8, HPC −2.1 and Zookeeper −4.0 respectively.
- **Address-with-port as one value** (`10.10.34.11:50010` → `<HOST_PORT>`): −5.8pp macro FTA
  (HDFS 93.3 → 33.3, Zookeeper 82.4 → 60.8). The oracle is explicit about this one: it writes
  `<IP>:<NUM>`, so joining the pair contradicts the annotation everywhere except Proxifier, whose
  own `close,` family writes `<*>` for the same text — the one place in the corpus set where two
  templates disagree about a single token.
- **Request line as one value** (`/v2/…/detail HTTP/1.1` → one placeholder): +0.06pp macro FTA,
  OpenStack FTA 67.5 → 68.4 with PA unchanged, i.e. the shape it fixes is not the shape PA scores.

The remaining `shape` bucket is the next target and it has a single cause: the oracle collapses a
value that spans several whitespace tokens (an HTTP request line, a syslog date, `403 bytes sent`)
into one `<*>`, while a whitespace tokenizer cannot. Masking rules can close part of it; the rest
needs a multi-token variable, which is a modelling change rather than a threshold.

Before paying for that change, it is worth separating the two kinds of gap inside the bucket.

**Multi-token variables are winnable — by modelling, not by masking.** OpenStack's 1,017 lines are
one statement form; its annotation is consistent (`931` lines, one template) and collapses
everything before the quoted request into one placeholder:

```
10.11.10.1 - - [26/Sep/2012:06:46:23] "GET /v2/…/servers/detail HTTP/1.1" status: 200 …
→ <*> "GET <*>" status: <*> len: <*> time: <*>
```

One `<*>` covers `10.11.10.1 - - [date]`, another covers `/v2/… HTTP/1.1`. A whitespace tokenizer
cannot produce either, and both are legitimate values (a client address plus its syslog prefix; a
request target plus its protocol). This is the case for a span-level variable, and it is the one
change that could move PA by several points: the ceiling below prices it at **8.0pp of macro PA**,
and at 48pp on Proxifier alone.

### How much room is left

The distance to the oracle has two parts, and they belong to different questions. One is what the
parser does; the other is what the annotation lets _any_ line-preserving parser do.
`benchmark/token-ceiling.ts` measures the second, because a claim of "we are behind" is only
actionable next to the ceiling it is behind.

A line is **feasible** when its template can be laid over the line's own tokens without inventing or
dropping text — every literal kept, every wildcard covering text the line has. Two classes are
reported, because they differ by one mechanism:

| Class   | Wildcard may…                  | Who is in it                                                              |
| ------- | ------------------------------ | ------------------------------------------------------------------------- |
| `token` | replace exactly one token      | a tokenizer that never merges tokens                                      |
| `run`   | replace one **or more** tokens | this engine already collapses spans (`HTTP_TARGET`), so this is its class |

Measured on the 16 corpora (`benchmark/token-ceiling.ts`, zero tokens, this release):

| Dataset     |        PA | `token` ceiling | `run` ceiling | Headroom (`run` − PA) |
| ----------- | --------: | --------------: | ------------: | --------------------: |
| Mac         |     98.1% |           97.4% |         99.9% |                 1.8pp |
| Thunderbird |     99.2% |           97.6% |        100.0% |                 0.8pp |
| Android     |     99.2% |           98.4% |        100.0% |                 0.8pp |
| Hadoop      |     99.5% |          100.0% |        100.0% |                 0.5pp |
| HPC         |     99.6% |           99.7% |        100.0% |                 0.4pp |
| BGL         |     99.8% |           99.7% |        100.0% |                 0.2pp |
| Spark       |     99.9% |           92.5% |        100.0% |                 0.1pp |
| HDFS        |    100.0% |           99.9% |        100.0% |                 0.0pp |
| OpenStack   |    100.0% |           49.1% |        100.0% |                 0.0pp |
| Zookeeper   |    100.0% |           99.9% |        100.0% |                 0.0pp |
| Windows     |    100.0% |           99.7% |        100.0% |                 0.0pp |
| Apache      |    100.0% |          100.0% |        100.0% |                 0.0pp |
| OpenSSH     |    100.0% |           99.9% |        100.0% |                 0.0pp |
| HealthApp   |    100.0% |          100.0% |        100.0% |                 0.0pp |
| Proxifier   |    100.0% |           52.6% |        100.0% |                 0.0pp |
| Linux       |     98.7% |           54.4% |         69.2% |           **−29.5pp** |
| **Macro**   | **99.6%** |       **90.1%** |     **98.1%** |            **−1.6pp** |

OpenStack, Spark and HDFS read above their `token` ceiling, and that is not a contradiction: the
first writes one `<*>` for `10.11.10.1 - - [date]`, a span of four tokens, and the engine's
`HTTP_TARGET` rule already collapses it. The `token` ceiling is a bound for a parser that cannot collapse; it is kept in
the table because the distance between the two ceilings prices a collapse mechanism per corpus.

**What the table changes.** The engine now reads PA **99.6%** against a `run` macro ceiling of
**98.1%** and a `token` ceiling of **90.1%**: masking collapses spans before Drain sees the line, so
the raw-whitespace `token` bound undercounts what the engine can reach (Proxifier 100.0% against a
52.6% token ceiling, Linux 98.7% against 54.4%). The per-corpus negatives (Linux −29.5pp) are the
same phenomenon in the other direction: where the annotation groups tokens finer than the raw line,
the engine's masking collapses them to one placeholder and still satisfies the annotation. The
ceiling is kept because it prices the remaining headroom on the corpora where masking cannot
pre-collapse a span.

**Where the headroom actually is.** What remains above the `run` ceiling is concentrated in
Mac (+1.8pp), Thunderbird (+0.8pp) and Android (+0.8pp); every other corpus sits at or below its
ceiling. Those families are the narrow typing questions the reachability ledger below breaks down
one line at a time, rather than a missing collapse stage.

### Where the unreachable lines go

`benchmark/reachability.ts` sorts the lost lines into the two questions a reader actually has:
_which of these could another reading win_, and _which of these no reading can win_.

A wrong line is **reachable** when its oracle template can be laid over the line's own tokens with one
wildcard per token and its oracle label is consistent across the corpus. On this release
**0 of 21 wrong lines (0.0%) are reachable**; two further lines are **annotation conflicts** (the
same raw token is labelled two ways elsewhere), and the other 19 are outside the class (all 16
`shape` lines plus three literal annotation-invented exceptions). The reason is not one thing:

| Mechanism                          | Lines | Example                                                                                     |
| ---------------------------------- | ----: | ------------------------------------------------------------------------------------------- |
| several wildcards inside one token |     5 | `at <*>:<*>:<*>` for `at Fri Jun 17 07:07:00 2005` — a date and a time written as one token |
| one wildcard over several tokens   |    11 | `lifetime <*>` for `lifetime 00:01`, `<*> <*>,` for `bytes sent,`                           |
| an annotation that invents tokens  | **0** | none in the sixteen corpora                                                                 |

The two conflict lines are Mac's quoted-path meter, and they contradict the corpus itself: the raw
token `path="/Users/xpc/Library/Google/GoogleSoftwareUpdate/Servers">` is annotated `path=<*>` on
two of the three lines that carry it (`E80`, `E76`) and `path="<*>">` on the third (`E77`). Across
those lines the three-field `path="…"` meter is labelled three ways — quotes kept on every field,
dropped on every field, or dropped on the last field only — and no deterministic mapping can
satisfy all three at once. The engine matches `E77` (the quoted-path rule), so the ledger records
the other two as `conflict`, not as headroom. Enumerating all eight per-position quote policies
(quoted or bare for each of the three fields) matches at most one of the three lines, so the corpus
caps this family at one correct line and the engine is at that cap
(`benchmark/reachability.test.ts`).

The first two are the two directions of the same disagreement, and neither is a defect: the annotation
writes its values _finer_ than a token in one case and _wider_ than a token in the other, while a
one-wildcard-per-token reading can only do neither. The third row is measured rather than assumed, and
it is zero — which is worth knowing, because "the annotation is wrong" is the easiest explanation to
reach for and the corpora do not support it.

The reachable ledger is therefore empty: what was left is a corpus contradicting itself on one token
(`conflict`) and two mechanisms a one-wildcard-per-token reading cannot imitate (`shape`). Every
remaining wrong line needs an annotation no member line satisfies, which is why the deterministic
plan stops here at the ceiling.

### What closing the run gap left

The collapse mechanism is built (`SpanCollapse`, `<+>`). It is measured the way every other
mechanism in this project is measured — as an ablation of one switch against the same engine
(`npx tsx benchmark/loghub-benchmark.ts --systems engine,engine-no-collapse`):

| System                    |       GA |      FGA |    PA |      PTA |   RTA |      FTA |
| ------------------------- | -------: | -------: | ----: | -------: | ----: | -------: |
| engine                    |    91.7% |    87.8% | 86.0% |    74.9% | 76.2% |    75.3% |
| engine, span collapse off |    88.7% |    86.2% | 86.0% |    73.1% | 76.2% |    73.9% |
| **difference**            | **+3.0** | **+1.6** |    ±0 | **+1.8** |    ±0 | **+1.4** |

Fifteen of sixteen corpora move by exactly zero — the mechanism is silent where no event was split
by width — and Proxifier moves on its own: **GA 3.9% → 51.2%, FTA 44.4% → 66.7%, PA 52.0% → 52.0%**.

Three things about that result are worth stating plainly, because the prediction was different:

- **Grouping, not parsing.** `PA` did not move. A run template abstracts to `<*>`, and the score
  compares the abstract string; ours reads `<*> close, <*> bytes <*> sent, …` while the annotation
  reads `<*> close, <*> <*>, …`. The annotation's wildcard swallows the unit words (`bytes`,
  `sent,`) and this licence refuses to absorb a word, because absorbing one cost 1.0pp of FTA on
  BGL. So the partition is now right and the string is still different, deliberately.
- **51.2%, not the ~100% the ceiling implied.** Proxifier's `open through proxy` event (954 lines)
  is split by the _type_ of its address, not by width: `<IP>:<NUM>` and `<HOSTNAME>:<NUM>` mask
  differently and Drain files them apart. Collapse reaches widths, not types, and the grouping
  metric credits a group only when no foreign line shares its template. The remaining 48.8pp on
  that corpus is 47.7pp of that one event (954 lines) and 1.1pp of small ones.
- **The ceiling was right about the mechanism.** `spanCollapse` is exactly the stage the `token`
  versus `run` columns priced; it just pays in `GA`/`FTA` rather than in `PA`.

### What a rare spelling means

The 47.7pp still missing on Proxifier was not a width problem, and closing it needed a decision the
engine already had to make elsewhere: _when a position carries two spellings, is the rare one a
value or a second event?_ Event separation answers that with a repetition floor (`≥3` sightings), and
the floor is wrong in both directions on this corpus:

- Proxifier's `open through proxy` family is 954 lines. 946 of them form one cluster whose last
  token is `HTTPS`; the other 8 have an **IP** as their target address instead of a hostname, so
  they land in a second cluster — and that cluster also holds the corpus's only 2 `SOCKS5` lines.
  Drain wildcards the protocol for all ten, so the 8 lines disagree with the annotation and the
  954-line group is never credited. `SOCKS5` is seen twice, one sighting short of the floor.
- Linux writes `session opened for user root by LOGIN(uid=0)` once among 122 `by (uid=0)` lines,
  inside a cluster that also holds four user names. The floor is the reason that line cannot be
  read by the template it belongs to (the self-consistency gate's last two failures).

Two rules close both, and each is priced by an ablation against the same engine:

| Rule                                                                                                                                                            | Evidence it uses                                                                                                                | Ablation                                  | Δ macro               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------- |
| **structural literal**: a minority of two is a vocabulary when the majority spelling is a literal some _other_ event keeps at that position                     | the templates the data plane just learned — the log has already declared that token structural text, so the floor's job is done | `--systems engine,engine-strict-minority` | **GA +3.0, FTA +1.1** |
| **adjacent outlier**: a single sighting is a second event when its text _contains_ the majority's (`LOGIN(uid=<NUM>)` ⊃ `(uid=<NUM>)`, `rhost=` ⊂ `rhost=<IP>`) | the literal skeleton of the two spellings                                                                                       | `--systems engine,engine-strict-outlier`  | **GA +0.4, FTA +0.1** |

Three things about the result are worth recording, because two of them are refusals:

- **The floor itself is not the defect.** Lowering it to two for _every_ position was measured
  first: it separates OpenSSH's `Failed password for root|uucp|ftp` at the user position and costs
  that corpus **18.8pp of GA and 18.7pp of PA** — a value distribution is not a vocabulary, and it
  looks exactly like one. The sibling-literal test is what distinguishes them.
- **"Different text" is not evidence of a different event.** The first form of the adjacency rule
  accepted any pair whose literal skeletons differed, and HPC lost 0.7pp of PA: its component name
  is a value, spelled `"alt0"` eleven times and `"SCSI-WWID:01000010:6005-…"` once. Adjacency
  (one skeleton _containing_ the other) is the narrower claim that survives.
- **A right partition can cost FTA.** Spark gains 1.8pp of GA and loses 1.8pp of FTA from the same
  rule: its `broadcast_*` cluster separates into the three groups the annotation has, and each of
  the three strings is wrong for an unrelated reason (a `stored as bytes` field this engine
  wildcards). Three wrong templates cost more PTA than one. The trade stays because the partition
  is the precondition for the strings to be fixable, and it is listed as open work rather than
  absorbed.

### A quantity is one value

Spark's last 149 wrong lines were one field: `(estimated size 5.2 KB, free 5.2 KB)`, which the
annotation writes `(estimated size <*>, free <*>)`. Three answers were needed at once, and only one
of them was about rare spellings:

| Question                                               | Answer                                                                                                    | Worth on Spark                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| is `broadcast_9_piece0` one value or a prefix + value? | one value — the annotation collapses it **74 times out of 74**, as it does for `rdd_…`, `task_…`, `job_…` | precondition (alone: GA −1.8, FTA +1.8) |
| is `bytes` / `values` a vocabulary or noise?           | a vocabulary, and now the only closed one in the cluster, so the existing rule separates it               | precondition                            |
| is `5.2 KB` a number and a word, or one quantity?      | one quantity, because **the members spell its unit differently** — `5.2 KB` against `93.0 B`              | **PA +7.4, GA +7.5, FTA +5.2**          |

The quantity rule is licensed by the variation itself, and that licence is what keeps it from
eating a literal: OpenStack writes `memory <*> MB, disk <*> GB` on 168 lines and no cluster of it
ever spells a unit two ways, so nothing there is read away. Once one quantity in a cluster drifts,
the sibling quantity that happens to hold kilobytes on every line (`free 317.1 KB)`) is the same
field with an unlucky sample, and is read the same way.

The mechanism is a run, not a wider token: the field is _narrower_ than the line, so the value and
its unit become one `<+>` that carries the unit's punctuation — `size <+>,` abstracts to `size <*>,`,
which is the annotation's own notation. Two details were paid for:

- **A run may carry a frame.** `RunTemplate` compiles `<+>,` as "a span whose last character is a
  comma", so the template both reads its own line back (the self-consistency gate stayed at zero
  failures) and renders the string scoring reads. Without the frame the template is `size <*> free`
  — one character from the annotation, and wrong.
- **A run template is never rewritten from per-line evidence.** Collapse answers the same question
  for a whole family, and its positions do not map onto a line's tokens. Re-expanding it from a
  cluster record put Proxifier's 947-line close event back to its per-width templates: GA 99.0 →
  51.6, caught by the same round's measurement rather than by a test.

Spark now reads **GA 99.5% / PA 95.5% / FTA 66.7%** (from 93.8 / 88.1 / 59.7). Its `PA` is above the
`token` ceiling of 92.5% and below the `run` ceiling of 100.0%, which is the same lesson doc 32
records for OpenStack: the ceiling is a property of the notation, not of the parser.

### Three spellings of one value

Three of this round's rules are the same defect measured three times: a _value_ was being written
down in a way no single token rule could claim, so the template kept a fragment of it and the
family lost its lines.

| Rule          | Observed                                                               | Masked before the rule                               | Oracle         | Corpus                 |
| ------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- | -------------- | ---------------------- |
| `MAC`         | `DHCPDISCOVER from 00:1c:42:e3:ba:c3 via eth1`                         | `from <NUM>:1c:<NUM>:e3:ba:c3`                       | `from <*>`     | Thunderbird, 566 lines |
| `BYTE_AMOUNT` | `phys_ram=64172MB used_ram=3436MB`                                     | `phys_ram=64172MB` (literal)                         | `phys_ram=<*>` | OpenStack, 15 lines    |
| `URI`         | `Input split: hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292` | `hdfs://<IP>:<NUM>/pjhe/logs/2kSOSP.log:<NUM>+<NUM>` | `hdfs://<*>`   | Spark, 75 lines        |

Each is a _placement_ decision as much as a pattern, and each placement was paid for:

- **`MAC` before `HEX` and `NUM`**, after `UUID`. The rule is at least six pairs, not exactly six:
  BGL writes two concatenated hardware ids as twelve pairs and masks the whole thing as one value,
  so an exactly-six rule left six pairs literal and cost that corpus 0.86pp of FTA — a regression
  the first version of the rule produced and the measurement caught.
- **`BYTE_AMOUNT` immediately before `NUM`**, the rule it exists to pre-empt. `NUM` refuses a digit
  run followed by a letter on purpose — that is how it tells `an14` from a value — so the byte unit
  has to be claimed by a rule of its own, and only the byte units: `5s` and `10ms` are durations
  whose suffix the annotation keeps as text far more often than it absorbs.
- **`URI` first in the chain**, because nothing after it can put a span that wide back together:
  `PATH` keeps the `/…` half, `IP` claims the host, `NUM` claims the port, and the oracle treats the
  three pieces as one value. The left lookbehind is what restricts it to a scheme — a bare address
  keeps its own reading (`src: /10.0.0.1:50010` is `<PATH>:<NUM>`).

Measured as a ladder, each rung against the engine with that rule absent from the chain (16
corpora, zero tokens):

| Rung                              |         GA |         PA |        FTA | Corpora that moved                             |
| --------------------------------- | ---------: | ---------: | ---------: | ---------------------------------------------- |
| before this round                 |     95.56% |     86.52% |     76.80% | —                                              |
| `MAC`                             |     95.61% |     86.62% |     76.99% | Thunderbird PA +1.55, FTA +2.92; Mac GA +0.80  |
| `BYTE_AMOUNT`                     |     95.61% |     86.68% |     77.24% | OpenStack PA +0.75, FTA +2.33; Linux FTA +1.73 |
| a frame admits an unmasked member |     95.61% |     86.80% |     77.35% | BGL PA +1.95, FTA +1.72                        |
| `URI`                             | **95.61%** | **87.04%** | **78.03%** | Spark PA +3.80, FTA +9.09; Hadoop FTA +1.77    |

Seven corpora moved and nine are bit-identical; none is lower. The fourth rung is not a masking
rule: `chdir(pwd)` is a member whose value the chain declined to mask, and the frame rule used to
require a marker in _every_ member, so BGL's `LOGIN chdir(<*>)` collapsed to `LOGIN <*>` — text the
annotation keeps, dropped from 18 lines. The licence is narrow on purpose: the middle must be
non-empty and must not be a bare placeholder word, because `<init>` is literal text the lexicon
protects (`a<init>b` is not a frame with `a` and `b` around a value).

### One sentence, several spellings

A cluster is a similarity decision over a fixed-width token vector, so a field one token wide
cannot join the spellings that vary in it: `removing chargen` against `removing daytime` is 0.50,
below every threshold that still merges what should be merged. Drain therefore keeps one cluster per
spelling, the literal stays in each template, and `PTA` — which credits a template only when every
line of its group is exact — charges the split exactly what it charges a wrong line.

No threshold can fix this, because the tokens that agree are the minority of a two-token line. The
merge is licensed by the **size of each spelling** instead, and each gate is paid for by a corpus:

| Gate                                        | Refuses                                                               | Who paid for it                                                                           |
| ------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| every spelling holds ≤ 2 lines              | a spelling that is itself a group                                     | Linux writes `syslogd startup succeeded` twice per program and its oracle keeps every one |
| the family holds ≥ 4 spellings              | a three-spelling field an event legitimately carries                  | Proxifier's `HTTPS` / `SOCKS5` is a protocol, and separation already owns it              |
| the varying position is not the first token | reading a program name as a field                                     | Linux's `syslogd`/`klogd`/`irqbalance` families are 3.3pp of FTA when merged              |
| the merged template keeps ≥ 1 literal       | `Android`'s one-token method names, which would merge to a bare `<*>` | Android −3.7pp FTA, HealthApp −5.8pp                                                      |

Measured as an ablation over 16 corpora: **GA 95.61 → 95.66, PA 87.04 → 87.09, FTA 78.03 → 78.43**,
with Zookeeper FTA 82.4 → 86.6 (52 parsed templates → 47) and Thunderbird GA/PA +0.8, FTA +2.4
(194 → 183). Fourteen corpora are bit-identical and none is lower.

The same corpus needed a second answer, and it is a _masking_ rule rather than a clustering one.
Thunderbird names a failed resolution with the whole namespace it tried:

```text
Warning: we failed to resolve data source name an14 an15 an16 … an128
→ Warning: we failed to resolve data source name <*>            (oracle)
```

The line is 123 tokens and every sibling differs only in where the list starts, so each built its own
template — 33 templates where the corpus has one. `SEQUENCE` claims the span: eight or more tokens
with the _same_ letters-then-digits prefix (a backreference, so `node3 rack7 slot2` is untouched),
replaced by one value. The floor of eight is what separates a collection from a line that is itself a
list: Thunderbird also writes `sda1 sda2 sda3 sda4` as a whole line, and its oracle keeps every token
— the single line the floor pays for against the 34 it recovers.

It has to run at the head of the chain, beside `URI` and `HTTP_TARGET`, because no token-shaped rule
can reassemble a span: a rule that rewrites one member at a time leaves `an<NUM> an<NUM> …`, and the
list is gone. Measured: **PA 87.09 → 87.20, PTA 78.15 → 78.84, FTA 78.43 → 78.85**, Thunderbird
PA 88.6 → 90.3 and FTA 56.6 → 63.1, parsed templates 183 → **152 against an oracle of 149**.

### A field is not a token

The tokenizer decides what a field is, and it decides by punctuation: `key=value` is two tokens,
`a##b` is five, `com.apple.X` is one. The annotation decides the opposite way — by _role_ — and the
two disagree exactly where a field is wider than a token. HealthApp writes the same list twice:

```text
setTodayTotalDetailSteps=1514038440000##7007##548365##8661##12361##27173954
  oracle  setTodayTotalDetailSteps=<*>                 ← the field is one value
  tokens  setTodayTotalDetailSteps= <NUM> ## <NUM> ##  ← six values, five literals

getTodayTotalDetailSteps = 1514038440000##7007##548365##8661##12361##27173954
  oracle  getTodayTotalDetailSteps = <*>##<*>##<*>##<*>##<*>##<*>   ← the opposite reading
```

So the rule cannot be "a value is a field". Three versions were built and measured, and the two that
lost are the interesting ones:

| Version                                                                                        | What it claims                    | Measurement                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| any unspaced `key=value`, whatever the value holds                                             | every field, including bare words | macro **PA 87.20 → 83.93, FTA 78.85 → 77.67**, GA 95.66 → 95.85: HealthApp +12.50pp, OpenSSH −25.10 (`tty=ssh`, `user=root` are event text there), Linux −17.60, Android −21.65                                                           |
| the same, but the value must hold a punctuation (bare words excluded)                          | structured values only            | macro **GA 95.66 → 97.05, PA 87.20 → 86.33, FTA 78.85 → 79.00**: HealthApp +12.35, Linux −16.50 (`user=root` became a literal once the better grouping made the cluster pure), Android −9.90 (`ready=true`, `force=false` are event text) |
| any unspaced `key=value` whose value is not a bare word (booleans, `tty=ssh`, `null` excluded) | the same, minus stable flags      | same trade at a smaller size: GA +1.15, PA −0.90, FTA +0.15 (79.00) — still a parsing regression, so still refused                                                                                                                        |
| **a `#`-joined run of numbers immediately after `=`**                                          | the one shape both sides agree on | **PA 87.20 → 87.95**, FTA 78.85 → 78.93, HealthApp PA 86.2 → 98.3, **fifteen corpora bit-identical**                                                                                                                                      |

Two boundaries in the shipped rule are load-bearing, and both are the corpus's own syntax rather than
a threshold. The `=` must be unspaced — the spaced form above is the annotation's other reading, and
dropping the anchor costs HealthApp **2.67pp of FTA** (78.67 → 76.00) while gaining nothing on the
241 lines the rule still fixes. And the run must be the whole field — a `#` on either side refuses
it, so Thunderbird's `relay=#<IP>#@localhost`, where `#` frames one value instead of joining a list,
keeps its delimiters.

The conclusion is the one the ceiling measurement keeps reaching: the annotation masks a field by its
role, and a masker that runs before the corpus is seen cannot read a role. What it _can_ read is
syntax, and the only syntax worth claiming is one where both readings agree.

There is one exception, and it is worth stating as an exception rather than smuggling in as a rule:
when the log **names** the field in words, the word is the syntax. `session closed for user root`
carries its own field name, three corpora write the phrase (291 lines: Thunderbird 43, Linux 246,
OpenSSH 2) and all three annotate the name as a value. Left to the cluster the name is the one token
that varies, so Linux splits `cyrus` / `news` / `test` into one template per user and pays for it in
both grouping and template credit. The licence is the phrase — the two words `for user` — and the
lookbehind stops there on purpose: `user=root` is _not_ masked, because OpenSSH and Linux write it
inside `authentication failure` and both annotations keep the value. Worth **PA 87.95 → 88.09,
FTA 78.93 → 79.50**, Thunderbird PA 90.3 → 92.5, OpenSSH FTA 80.8 → 88.5, thirteen corpora
bit-identical.

### A literal is text when a value stands beside it

Masking decides text against value one line at a time, and a cluster can disagree with that
decision without contradicting it. Linux writes the shape on 118 lines:

```text
authentication failure; logname= uid=0 euid=0 tty=NODEVssh ruser= rhost=218.188.2.4   ×117
authentication failure; logname= uid=0 euid=0 tty=:0      ruser= rhost=              ×1
  oracle (117)  … tty=NODEVssh ruser= rhost=<*>
  oracle (1)    … tty=:<*>      ruser= rhost=
```

Both spellings of the field carry a placeholder-free majority (`tty=NODEVssh`) and a
placeholder-carrying minority (`tty=:<NUM>`). That is a difference in _kind_: masking found nothing
variable in the first and the variable part of the second, so the first is what the event says and
the second is what one line put there. Refusing the pair — which is what every floor in the
separator does — cost all 117 lines their literal, and that was **5.9pp of the corpus's PA**, the
largest single correction left in the long tail.

Two rules were added this round, and both narrow a wildcard rather than widen it, so the failure
mode is "no gain" rather than "loss". Each is priced against the engine with the rule switched off:

| Rule                                                                                                                           | What it reads                                       | Worth                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **witnessed literal** — the majority spelling of a keyed field is text when every other spelling reaches through a placeholder | the _kind_ of each spelling, plus a dominance floor | macro **PA 88.19 → 88.56, GA 95.66 → 96.03, FTA 79.64 → 79.67**; Linux PA 46.4 → 52.3, GA 75.3 → 81.2; **15 corpora bit-identical** |
| **bracket frame** — a bracket pair every member shares is structure, and what is inside it is the value                        | disagreement _inside_ a pair, with both ends shared | macro **PA 88.46 → 88.56, FTA 79.53 → 79.67**; Thunderbird PA 92.5 → 93.7, FTA 64.5 → 66.5, Mac PA +0.4                             |

Three gates keep the first rule from reading a field as text, and each is a corpus:

- **The field must be keyed.** `tty=NODEVssh` and `tty=:<NUM>` agree on `tty=` and differ only about
  what the field holds. HPC's `"alt0"` against `"SCSI-WWID:<NUM>:<NUM>-<NUM>"` is one device name
  rendered two ways, and reading the short spelling as text costs eleven lines their wildcard
  (PA 94.5 → 93.8 there).
- **The minority must not rival the majority.** At 2:1 the position is a field with two spellings
  and the annotation masks it; the measured corpora sit at 117:1 and 12:1.
- **A bare-word alternative refuses the pair.** `tty=ssh` is neither text nor a value skin, and the
  shipped outlier path already decides those.

The second rule refuses one-sided punctuation outright, which is a measurement rather than a
preference: a trailing `:` or `]` kept as a frame cost Thunderbird 1.0pp FTA and Proxifier 1.6pp.
A _pair_ is a different claim — it says where the value both starts and stops — and it is the only
form that ships. An empty pair (`[]`) is a token, not a frame, and a pair with nothing inside it is
refused like any other value that is the frame's own literals.

### Two vocabularies that move together

A cluster is built by similarity, so two statements that differ at two positions land in it,
and the separator refuses them: two closed vocabularies in one cluster cannot say which one
the event is about — `task 0 step 5` against `task 1 step 6` is a value at each position, and
choosing either one writes a template that denies half the members.

Hadoop's task state machine is the corpus that shows the exception:

```text
2015-10-18 18:01:01,007 INFO Task        Transitioned from NEW to SCHEDULED    ×11
2015-10-18 18:01:01,007 INFO TaskAttempt Transitioned from NEW to UNASSIGNED   ×14
  annotation   … <*> Task        Transitioned from NEW to SCHEDULED
  annotation   … <*> TaskAttempt Transitioned from NEW to UNASSIGNED
```

Both positions are closed vocabularies, and both are **names**: `Task` and `SCHEDULED` are
words the log says, while `0` and `<NUM>` are values whatever surrounds them. So the question
"which position is the event about" is the wrong question here — the answer is _both_, and the
gate is an alphabet rather than a count.

Three further gates are what keep the reading from becoming a grouping loss, each measured:

- **The positions must be one variable.** A `TaskTransaction` line always says `SCHEDULED` and
  a `TaskAttempt` line always says `UNASSIGNED`, so the two positions are in bijection: each
  combination is one event, each event one combination. Rendering three positions that vary
  _independently_ turns one event into the product of their spellings and measured
  **GA −2.5pp** (96.03 → 93.55) before this gate existed, with PA +0.27 — a trade the
  product does not want.
- **The claim must cover the whole varying part of the shape.** BGL writes
  `… node map from file <*> : No child processes` and `… : Bad file descriptor`, where the
  first word carries more spellings than a vocabulary may hold. Rendering only the last two
  keeps `processes` and loses `No`, a half phrase no reading of the event produces — that
  shape measured BGL FTA −0.44pp.
- **A keyed position is not a candidate.** `event EventType: Task` stays `<*>`: the annotation
  writes a keyed field as a field, and `claimDiscriminator` already owns that reading.

Worth, against the engine with the rule switched off
(`benchmark/results/word-vocabulary.json`): **GA 96.03 → 96.35, PA 88.56 → 88.83,
FTA 79.67 → 80.17** — Hadoop GA 96.1 → 99.3, PA 85.4 → 88.6, FTA 62.8 → 70.1; Mac GA 81.5 →
83.0, FTA +0.4; BGL PA 96.1 → 96.7, FTA +0.3; **no corpus lower on any metric**, wrong lines
3,662 → 3,575. Switch: `eventSeparation.wordVocabulary`.

### A list has no length

Span collapse merges one event's rendered widths into a `<+>` template, and it may absorb at most
three tokens per side. That ceiling is a _word_ guard: a span wide enough to reach the next sentence
is how `… : <*> <*> <*>` was once fused with `… : Permission denied`, which cost BGL 1.0pp of FTA.

A list is the case the ceiling was never about. HDFS queues blocks for deletion:

```text
BLOCK* ask 10.251.31.132:50010 to delete blk_-6215004140499604499
BLOCK* ask 10.251.31.132:50010 to delete blk_1 blk_2 … (99 of them)
→ BLOCK* ask <*>:<*> to delete <*>
```

Drain files those lines under three widths — 6, 14 and 105 tokens — and the run ceiling refused all
of them, so each width kept its own template and the corpus carried two spurious templates
(`PTA` 87.5% against an oracle of 14).

Three things are true of that span and of nothing else in the corpus:

- **It holds no word.** Every token in it is a placeholder. There is nothing for the ceiling to
  protect, so the ceiling does not apply.
- **Its length is not a property of the event.** One queued block and ninety-nine are the same
  sentence; the annotation writes `<*>` for both.
- **Its boundary is not a decision.** The value beside the run has no literal between it and the
  run, so it belongs to it: `to delete | <NUM> ×99` leaves the reference's own `<NUM>` outside the
  gap, and a template that keeps it writes `to delete <*> <*>` — two wildcards where the annotation
  writes one. Only a span of values absorbs this way; a span with wording keeps its boundaries,
  because the wording is the anchor the merge was licensed on.

Worth, against the engine with `spanCollapse.unboundedValueRun` off
(`benchmark/results/value-run.json`): **FTA 80.17 → 80.59, GA 96.35 → 96.36, PA ±0**, HDFS FTA
93.3 → 100.0 with 14 templates against an oracle of 14, and **fifteen corpora bit-identical**. The
refusal it replaces is still a refusal for every span that carries a word — that test case is kept,
because the round that lifted the ceiling for lists is the round most likely to lift it by accident.

### An empty field is a value

Linux writes the same authentication failure 490 times, and one of those lines reports nothing in the
address it came from:

```text
authentication failure; logname= uid=0 euid=0 tty=NODEVssh ruser= rhost=218.188.2.4   ×489
authentication failure; logname= uid=0 euid=0 tty=:0       ruser= rhost=                 ×1
→ authentication failure; logname= <*> euid= <*> tty=:<*> ruser= rhost=
```

That single line was the last one in the 16 corpora that no template admitted, and three separate
readings were missing:

- **Matching.** The cluster's template says `rhost=<*>`, and the line puts nothing after the key. A
  `<*>` that _ends_ a keyed token now stands for the empty value: the field is there and holds
  nothing, which is one of the renderings a value has. A bare `<*>` token still demands a token —
  otherwise every template would match every line — and a typed placeholder still refuses the empty
  string, because nothing is not a number. The loose tier forgives the type, which is what loose is
  for.
- **The frame.** One member with no value used to decay the whole event's frame: `rhost=<*>` became a
  bare `<*>` for all 490 lines the moment the empty line was visible in the sample. A frame is real
  when some _other_ member puts something after the key, so an empty member no longer removes it —
  and a cluster where _every_ member spells `rhost=` keeps the token as the literal it is.
- **The rendering.** The line answers for its own empty field. A template token `key=<*>` against a
  line token `key` writes `key`, and no evidence from the cluster is needed or used: the line is its
  own witness, and the rewrite can only narrow the template to what the line actually says.

Worth, measured against the engine without the reading (`engine-no-witness`, which prices both halves
of "a spelling belongs to its line"): **PA 88.8375 → 88.8406, PTA 80.6702 → 80.7250, FTA 80.5855 →
80.6394**, Linux PA +0.05pp and FTA +0.86pp, **fifteen corpora bit-identical**, and self-consistency
at **32,000 lines / 0 failures / 0 unmatched**. The line count is one; the contract it closes is the
one the engine is built on, and this is the first round where that contract is exact.

### A closer with no opener belongs to the value

Hadoop's resource ledger writes a nested field on every heartbeat:

```text
maxContainerCapability: <memory:8192, vCores:32>      ×148
oracle   maxContainerCapability: <memory:<*>, vCores:<*>
engine   maxContainerCapability: <memory:<*>, vCores:<*>>
```

The `>` after `32` closes the `<` that was opened _before_ the token, so the token owns no opener for
it. Keeping it as literal text produced `vCores:<*>>`, a template no oracle contains and no member
line renders back — the value run simply continues through the closer. The reading is that **a `>`
with no matching `<` in its own token belongs to the value it follows**, and it is confined to a
token that holds a value at all: without a placeholder there is nothing for the closer to belong to,
and `1>0` stays text.

Worth, measured against the engine without the reading (`engine-no-closer-absorption`): **PA 88.8406
→ 89.3812, PTA 80.7250 → 81.0628, FTA 80.6394 → 80.9818**, GA unchanged at 96.3625. Hadoop PA 88.55
→ 95.85 and FTA 70.09 → 74.36, Mac PA 65.25 → 66.60 and FTA 62.05 → 63.25, and **the other fourteen
corpora are bit-identical**. It is the largest single gain since the word vocabulary: 0.34pp of
template F1 for one predicate and zero tokens.

Those two numbers are the chain as it stood when the reading landed, because an ablation is a
statement about a chain, not about a rule in the abstract. On the current chain the same switch reads
**89.3625 / 80.9465** against 89.9031 / 81.2889 — a delta of +0.54 / +0.34, i.e. the contribution is
stable while every later reading moved the baseline it is measured from. The file
`benchmark/results/annotation-conventions.json` is regenerated on every push, so the current pair is
always the one CI produced.

### Two readings the template metric refused

Two more readings looked the same way and did not survive the same test. Both are recorded here with
their numbers so they are not retried, and both are the reason a _position_ count is not evidence:

| Reading                                                 | Positions won | Positions lost | Template-level result                                                     |
| ------------------------------------------------------- | ------------: | -------------: | ------------------------------------------------------------------------- |
| a keyed `null` is a value (`ws=null,` → `ws=<*>,`)      |            30 |              6 | **Android FTA −0.58**, macro PA −0.003, macro FTA −0.037                  |
| a keyed decimal is two values (`x=333.0` → `x=<*>.<*>`) |           200 |             20 | Android +1.96 FTA but **HealthApp −1.33** and Mac −0.39: macro FTA +0.014 |

Both rows are re-measured in CI by `benchmark/annotation-claims.ts`, which is also where the
position-level table lives; the template-level verdicts below are from the ablation, and the ablation
is the arbiter.

The first is the clearest case in the corpus set of a position count pointing the wrong way: masking
`ws=null,` fixes the 30 lines whose annotation masks it and drags the _other_ members of the same
cluster into `ws=<*>`, which the annotation keeps as `ws=null,` on 6 lines and as a literal spelling
on many more. A token that is wrong for its cluster costs a whole template, not a line.

The second is a genuine convention conflict with no syntactic discriminator: Android reads a keyed
decimal as two values on 199 of 199 occurrences, HealthApp reads `old=6983.0` as one on 17 of 17.
Nothing in the text distinguishes them, so a masker that runs before it has seen a corpus cannot
choose — and the macro gain is +0.014pp, i.e. the reading would be a corpus name, not a mechanism.
Dropping the `:` half of the anchor was the one real bug in the first draft: it swept in every
timestamp (`09:21:58.929`) and cost Mac 7.8pp of FTA for nothing.

### The name before a call is a value

Four positions in the chain now read one thing: a name standing where a **call** begins is a value,
not part of the event's text. Each was measured on its own before it went in, and the four together
are priced by one switch, `engine-no-value-namespaces`.

| Position                                    | The corpora write                            | Oracle                            | Engine before                                |
| ------------------------------------------- | -------------------------------------------- | --------------------------------- | -------------------------------------------- |
| a bundle id whose entity is one label       | `com.apple.Addres(31211)`                    | `<*>(<*>)`                        | `com.apple.Addres(<*>)`                      |
| a parameterised class used as a call target | `IOThunderboltSwitch<0>(0x0)::listenerCall…` | `<*>(<*>)::listenerCallback`      | `IOThunderboltSwitch<0>(<*>)::listenerCall…` |
| a `jvm_` worker id                          | `jvm_1635735334421_0001_m_000000_0`          | `<*>`                             | `jvm_<NUM>_<NUM>_m_<NUM>_<NUM>`              |
| a source file name                          | `Source file=idotransportmgr.cpp`            | `Source file=idotransportmgr.cpp` | `Source file=<*>`                            |

The first two are new rules (`BUNDLE_CALL`, `GENERIC_CALL`); the third adds `jvm` to the closed list
of `COMPOSITE_ID` kinds; the fourth is a guard on `HOSTNAME` — a host name never ends in `.cpp`.

What licenses the two new rules is the **context**, not the token shape. A `::` qualifier is not a
value on its own: the annotation keeps `CCFile::captureLogRun` on 53 Mac lines and
`AppleCamIn::systemWakeCall` on 56, and a blanket "the qualifier is a value" rule was refused at 193
positions won against 287 lost. What the annotation does mask is the name when the token _is_ a call,
and the parenthesis is the discriminator that says so.

Worth, measured one switch at a time:

| Switch off                   |      PA |     PTA |     RTA |     FTA | GA / FGA          |
| ---------------------------- | ------: | ------: | ------: | ------: | ----------------- |
| `engine` (both on)           | 89.9031 | 81.3692 | 81.4513 | 81.2889 | 96.3625 / 92.2749 |
| `engine-no-value-namespaces` | 89.4312 | 81.0821 | 81.1614 | 81.0006 | 96.3625 / 92.2749 |
| `engine-no-objc-selector`    | 89.8531 | 81.3499 | 81.4330 | 81.2701 | 96.3625 / 92.2749 |
| delta, namespace reading     | +0.4719 | +0.2871 | +0.2899 | +0.2883 | ±0                |
| delta, selector index        | +0.0500 | +0.0193 | +0.0183 | +0.0188 | ±0                |

Per corpus, the namespace reading takes Mac PA 67.40 → 71.35 and FTA 63.55 → 64.46, Hadoop PA 95.85
→ 96.90 and FTA 74.36 → 76.92, BGL PA 96.70 → 98.45 and FTA 84.44 → 85.23; the selector index adds
Mac PA 71.35 → 72.15 and FTA 64.46 → 64.76. **Every other corpus is bit-identical under both.**

Three more readings were measured in the same round and **refused**, and the numbers are why:

| Reading                                                                              | Position level              | Template level                                       |
| ------------------------------------------------------------------------------------ | --------------------------- | ---------------------------------------------------- |
| a `Class::method:` logger position masks the class (69 Mac lines, no counterexample) | 69 won, 0 lost              | FTA **+0.006pp**, but GA **−0.0375pp**: not worth it |
| `HOSTNAME` requires every label to be two characters or more                         | 93 positions, 60 for us     | **Proxifier FTA 77.8 → 56.0**, macro GA 96.4 → 93.4  |
| a `host:port` pair is two tokens                                                     | the Hadoop and OpenStack 28 | 4,365 positions keep `<*>:<*>` as one token          |

The first is the cheapest refusal in the project: a rule with no counterexample anywhere still lost a
grouping point for every 0.006pp it gained, so it was deleted rather than kept as a feature. The
second is the sharpest: `n.leader` inside Zookeeper's `Notification:` lines reads as a host name
because a DNS label may be one character, and tightening that guard to remove the false positive
cost Proxifier 21.8pp of template F1 — its host names are spelled `a.b` and its lines are unparseable
without them. A position count of 60-against-33 said the opposite.

### A date written in words is one value

Two defects on this page were found at a scale the 2,000-line slices cannot reach, and both are
about a value the chain had already half-read.

**A bracketed date.** Apache's error log opens every line with `[Sun Dec 04 04:49:06 2005]`. `NUM`
masks the day, the time and the year and leaves the weekday and the month as literals, so one event
is filed under seven weekday names times twelve month names: the full 51,978-line corpus reads
**365 templates** where its annotated slice has 29. `ALPHA_DATE` claims the whole bracketed run, and
the same corpus reads **32**.

| Reading                               | 16-corpus macro (GA / PA / FTA) | Full Apache error log |
| ------------------------------------- | ------------------------------- | --------------------: |
| a date written in words, anywhere     | **93.5219 / 89.9031 / 81.2474** |                     — |
| the same date, bracketed — what ships | **96.3625 / 89.9031 / 81.2889** |              365 → 32 |
| `engine` without the rule             | 96.3625 / 89.9031 / 81.2889     |                   365 |

The wide reading's row carries no template count because it is not a switch: it existed for one
measurement and was refused, and the count that matters is the one the shipping build produces. (It
was 33 on the Apache log while the rule was being priced, against 371 for the rule-free build of that
day; both numbers moved when the defect below was fixed, which is why neither is quoted here.)

Unbracketed, the same run is a _different_ reading: Linux writes `… at Fri Jun 17 07:07:00 2005` and
annotates `… at <*>:<*>:<*>` — three values, not one. Claiming the whole run there costs **Linux GA
81.2 → 35.75** and macro GA 3.4pp with PA flat, because the wider template merges events the
annotation keeps apart. So the narrow reading ships, and it is worth exactly zero on the benchmark
and eleven times fewer templates on the corpus the benchmark samples.

**A template filed at a width the line no longer has.** Structural recall is the last tier: it
answers when both the template registry and the data plane's matcher have declined. It looked for a
line's template under the line's token count _before_ masking, and a span mask changes that count —
`[Fri Jun 10 11:32:27 2005]` is five tokens unmasked and one (`[<ALPHA_DATE>]`) in the template that
was mined from it. So the tier held the answer and returned `null`: **180 Apache lines** were left
with no template at all, one bucket away from the row that described them. It now opens the masked
width as well, the corpus reads **0 unmatched**, and the distinct template count falls from **33 to
32** because the residue those 180 lines were rendering stops existing. Both halves are one
single-variable measurement on the shipping build: without the second width the corpus reads
33 templates and 180 unmatched, with it 32 and 0.

**A hyphenated host.** `HYPHEN_HOST` read `mesos-master-1` and wrote `<HOSTNAME>`, whose pattern
demands a dot. Nothing noticed until a run template was validated against the line it came from:
`<HOSTNAME>:<NUM>` cannot validate `mesos-master-1:48869`, so the template **denied 371,903 of its
own 16 million members** on Spark. The rule now emits `<HYPHEN_HOST>`, which has its own pattern —
and the sixteen corpora are bit-identical to four decimal places, because both names abstract to
`<*>` and a name that validates its own token changes no score. What it changes is whether the
template is _true_, which is the property the full-scale run exists to check.

### What is lost, and how much of it the annotation allows

Once the readings are in, the question changes from "which mechanism is missing" to "how much of
what is left could _any_ line-preserving parser reach". `benchmark/reachability.ts` answers it per
line: a wrong line is **reachable** when its oracle template can be laid over the line's own tokens
with one wildcard per token, and the rest need an annotation that no member line satisfies.

| Corpus                                                            |  Wrong | Reachable | Conflict |     PA |    FTA |
| ----------------------------------------------------------------- | -----: | --------: | -------: | -----: | -----: |
| Mac                                                               |      8 |         0 |        2 |  99.6% |  97.8% |
| Linux                                                             |      2 |         0 |        0 |  99.9% |  98.3% |
| Android                                                           |      1 |         0 |        0 | 100.0% |  99.4% |
| Thunderbird                                                       |      2 |         0 |        0 |  99.9% |  99.0% |
| Hadoop                                                            |      0 |         0 |        0 | 100.0% | 100.0% |
| HPC                                                               |      6 |         0 |        0 |  99.7% |  93.8% |
| BGL                                                               |      2 |         0 |        0 |  99.9% |  98.3% |
| Spark                                                             |      0 |         0 |        0 | 100.0% | 100.0% |
| Windows                                                           |      0 |         0 |        0 | 100.0% | 100.0% |
| HDFS, OpenStack, Zookeeper, Apache, OpenSSH, HealthApp, Proxifier |      0 |         0 |        0 | 100.0% | 100.0% |
| **All**                                                           | **21** |     **0** |    **2** |        |        |

**0 of 21 wrong lines (0.0%) are reachable; 2 are annotation conflicts**, and the split between
the error taxonomies is exact rather than approximate — the cross-tab is printed by the tool itself
(`benchmark/results/reachability.md`), so it cannot drift from the score:

| Kind         | Wrong | Reachable | Conflict | Where the rest goes                                                                    |
| ------------ | ----: | --------: | -------: | -------------------------------------------------------------------------------------- |
| `shape`      |    16 |     **0** |    **0** | the annotation drops text no member line has, or writes a field narrower than the line |
| `over-mask`  |     0 |     **0** |    **0** | a name the annotation keeps that masking replaced                                      |
| `under-mask` |     0 |     **0** |    **0** | a literal masking kept that the annotation replaced                                    |
| `literal`    |     5 |     **0** |    **2** | the same number of tokens, a different literal frame                                   |

The second table is the same tool at the current commit; the first is history. At `8d45a6e` the same
ledger read 1,590 of 3,571, and the 173 lines the closer fixed are exactly the drop in `literal`
(975 → 805) with `shape` untouched. The namespace and selector readings moved the other two
under-mask and over-mask buckets and `literal` again (805 → 659) — 167 lines; the qualifier reading
took another 101 out of `literal` (659 → 558). The later evidence-gated readings (witnessed literal,
bracket frame, narrowing) took 119 lines out of `over-mask` (448 → 329, total wrong 3,130 → 3,011) —
and the m26 rules (masking, closer absorption, event separation) took another 2,888 wrong lines out
of the ledger, leaving 123 with `shape` at 19.

Three of the remaining `literal` lines fall outside for the reason the ceiling names: annotations
that _invent_ a wildcard rather than drop one, such as Android's empty `vibrate=[]` written
`vibrate=[<*>]`, and the other two are Mac's quoted-path annotation conflict — the same raw token
is labelled `path=<*>` on two lines and `path="<*>">` on the third, so no consistent rule can match
both sides. So the ceiling is not a slice of the loss — `shape` is almost all of it, and the
taxonomy the diagnosis already used says which part of the remainder is a masking question.

Three families are worth naming with their numbers, because the ledger counted all three as reachable
at that snapshot and only one of them could be reached by a rule that survives the other corpora:

- **HPC's 105 lines were reachable one at a time and not together.** At that snapshot `via interface alt0|ee0|scip0` was
  a closed vocabulary of names in which the annotation keeps every spelling; `Failed password for
root|uucp|ftp` is a closed vocabulary of names in which the annotation masks every spelling. No
  token, no count and no statistic distinguishes them, so the per-line ledger says reachable while the
  joint template that would reach them says otherwise. The later evidence-gated readings cut HPC to
  **8 wrong / 2 reachable** lines (PA 99.6% / FTA 91.7%). The rule that would split HPC was measured
  across all 16 corpora: **GA 96.36 → 95.07, PA 88.84 → 87.64, FTA 80.59 → 79.82**, with HPC
  **+4.55/+4.61** and OpenSSH **−19.15/−11.27**, Zookeeper **−2.00/−2.92**, Hadoop **−1.95/−1.44**,
  BGL **−0.90/−0.71**.
- **Proxifier's 947 lines needed a template narrower than its lines.** The annotation writes
  `<*> <*>,` for `0 bytes (1 KB) sent,`, five tokens as two; a run could collapse the span (`<+>,`),
  but the row would then read `<*> close, <*>, <*>, lifetime <*>` — six tokens against eight. The
  shape is a convention of the annotation, not a shape of the event. The value-run and rare-spelling
  passes later closed the family: Proxifier now reads **100.0% PA / 100.0% FTA**.
- **The structured frame is not one shape, and its shapes contradict each other on one corpus.**
  The last open candidate was a bracket whose interior is a structure rather than a value: Mac writes
  `Dir file [<*>-<*>-<*>,<*>,<*>]-<*>` (31 lines) and OpenStack writes
  `network-vif-plugged:<*>-<*>-<*>-<*>-<*>` (22). Counting every bracketed token whose placeholder
  count differs from the annotation's splits it into at least five readings, and three of them are the
  same Mac file stamp:

  | Shape | Positions | The annotation's reading                                                      |
  | ----: | --------: | ----------------------------------------------------------------------------- |
  |   1→6 |        62 | Mac's `[2017-07-03_13,48,39.362458]-CCIOReporter-002.xml` keeps the frame     |
  |   8→1 |        21 | the same stamp behind `path:` is masked whole                                 |
  |   7→6 |        21 | a third split, `[…]` without the underscore segment                           |
  |   1→2 |        13 | Hadoop's `[hdfs://host:port]` is two values — against Spark's 77 `hdfs://<*>` |
  |   0→1 |       109 | the annotation _invents_ a placeholder inside the bracket (`(threshold=<*>)`) |
  |   1→0 |       104 | Zookeeper's `(n.leader)` is kept — see below                                  |

  The `1→0` row is the one that looked like a mechanism and is not: the engine masks `(n.leader)`
  because a DNS label may be a single character and `HOSTNAME` reads it as a host. Tightening that
  guard fixes 60 Zookeeper positions, and it costs **Proxifier 21.8pp of FTA** — its host names are
  spelled `a.b`. Every reading in the table is refused by a larger family inside the same 32,000
  lines, so the bracket is closed as a mechanism and stays open only as a corpus-specific
  convention.

### Claims the corpora refuse

Every line that was reachable above invites a rule, and the ones close enough to the data are written down
and measured before they are written as code. `benchmark/annotation-claims.ts` reads them against all
32,000 annotated lines: **wins** is where the annotation reads the position the way the claim does and
the engine does not, **breaks** is where the annotation reads it the other way and the engine already
agrees there, so it is what the change would take away.

| Claim                                                                    | Wins | Breaks |  Cost | Verdict      |
| ------------------------------------------------------------------------ | ---: | -----: | ----: | ------------ |
| A `)` or `]` with no opener in its token belongs to the value it follows |    0 |  1,816 |     — | refused      |
| A placeholder glued to letters is one value with them                    |    0 |  2,580 |     — | refused      |
| A name with a digit index (`ee0`, `alt0`) is text, not a value           |    0 |    105 |     — | refused      |
| The qualifier before `::` is a value                                     |    0 |    525 |     — | refused      |
| A `null` written after a key is a value                                  |    1 |     41 | 41.0× | **reversed** |
| A keyed decimal is two values (`x=333.0`)                                |    0 |    165 |     — | **reversed** |

The `>` half of the first row is a mechanism now (`CloserAbsorption`), so its wins are zero by
construction — what is still refused is `)` and `]`, which the corpora keep. The third row is HPC's
`via interface ee0` and the fourth Mac's `<*>::setAwdlAutoMode`. Read corpus by corpus the last two
are the interesting ones:

- **The device name splits HPC against itself and against BGL.** HPC's annotation keeps `ee0` and
  `alt0` on 91 lines and masks `storage234` on 36 of its own; BGL masks `U11` on 31 and keeps it on
  one. After the current masking chain the claim now wins 0 lines and breaks 105 — the engine already
  agrees with the corpora wherever they have an opinion.
- **The `::` qualifier is contradicted inside one corpus.** Mac's annotation masks it on 193 lines and
  keeps it on 287, and BGL keeps all 35 of its own. `IdoTransportMgr::SendPacket` and
  `<*>::setAwdlAutoMode` are the same shape with opposite readings, in the same 32,000 lines; the
  claim wins 0 lines and breaks 525.

The **verdict** column is the one opinion this table is allowed. `refused` means the annotation
currently reads the position the other way; `reversed` means the reading was implemented and priced,
and lost at the template level even though it _wins_ at the position level — which is why the column
exists at all. `--strict` fails the CI job if a refused ratio ever flips, because a refusal is a
measurement and a measurement can expire; a stale one is worse than none, since it reads like evidence.

That is what the remaining template-F1 gap is made of: masking conventions, each of which has a corpus
that argues the other way. The honest way across the ones that remain contested is to learn the
convention from examples, which is what the LLM control plane is for and what
`benchmark/results/hybrid.json` measures separately.

### A batch answers like a reader does

`parseBatch` used to answer from the state it saw _before_ the three stages that rewrite templates
ran. The defect is order-dependent, which is why it survived four rounds of measurement: a group's
early members keep the raw template for the life of the batch, and the group's later members see
the completed frame.

Isolated, it is visible: 568 identical lines (`synchronized to 10.100.20.250, stratum 3`) parsed on
their own split into two templates, 319 keeping the comma and 249 reporting
`synchronized to <*> stratum <NUM>`. In the published 2,000-line run it stayed hidden, because other
lines had already created the frame before these arrived, so the corpus read 96.0% grouping either
way and no metric moved when it was fixed. That is the point: the published numbers were right for
the wrong reason, and the answer depended on arrival order.

`parseBatch` now returns `match()`'s answer for every line, and only re-reads when a stage actually
wrote something. `logId` is the caller's own identity — one id per submitted line, none for the
reads the stages perform on their own behalf — which is a second defect the same test found
(consolidation's internal `matchSync` calls were consuming ids).

## Reproducing a published number

1. Check the metric definition above matches the one you are comparing against — in
   particular whether grouping accuracy is the strict or the overlap-tolerant variant.
2. Check the corpus and annotation release.
3. Check whether the number is a macro or micro average.
4. Check the model and its price table entry, for cost.

If any of the four differs, the numbers are not comparable and should not be placed in the
same table.

## The best measured combination is the shipped default

A leaderboard ranks systems, but a ranking by accuracy alone would choose the oracle
ceiling (it reads the annotation) or a paid hybrid whose FTA edge sits inside the
repeat-protocol's noise floor. Neither is a combination a user can install. The
selection gate closes that gap: it scores only **deliverable** systems — a real
deterministic or provider-backed run with no failed dataset — by a normalised utility

```
efficiency = 1 / (1 + tokensPer1k / costScale)
utility    = accuracyWeight × FTA + costWeight × efficiency
```

with public defaults `accuracyWeight = 0.7`, `costWeight = 0.3`, `costScale = 10_000`
tokens per 1k lines. Efficiency is 1 for a zero-token system and halves at the cost
scale, so a free engine beats a paid hybrid unless the hybrid's FTA gain clears an
explicit price. FTA is the anchor because GA saturates and PA alone rewards
over-splitting.

The gate is `pnpm verify:selection`: it reads `benchmark/results/deterministic.json`,
excludes the oracle ceiling and any row with a failure, prints the ranking to
`benchmark/results/selection.md`, and **fails CI if the shipped default (`engine`) is
not the scored winner**. The weights are overridable for sensitivity tables and every
override is printed with the table, so no ranking can be quoted without the price of
accuracy that produced it. `benchmark/select-best.test.ts` feeds a published hybrid readback
(+0.0183pp FTA for 9,150 tokens/1k on the current run) and requires the free engine to win by that
price; `benchmark/seam.test.ts` separately asserts that the harness `engine` is the
behaviour of `new LogParserPipeline()`. Together they make "best measured == shipped"
a measured fact rather than a prose claim.
