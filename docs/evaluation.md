# Evaluation

Accuracy numbers are only comparable when the metric, the corpus and the oracle are the
same. This page states all three, so a number from this project can be checked against a
published one — and so a number that _cannot_ be compared is visible as such.

## How to run

```bash
# zero-token systems over all 16 corpora
pnpm benchmark

# with a model: miss resolution + template review
DEEPSEEK_API_KEY=... pnpm benchmark:llm

# one mechanism off at a time
pnpm benchmark:ablation

# a subset
npx tsx benchmark/loghub-benchmark.ts --datasets HDFS,Hadoop --systems engine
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

## Cost

```
tokens/1k = (prompt + completion tokens) / lines × 1,000
$/1k      = Σ (promptTokens × inputPrice + completionTokens × outputPrice) / lines × 1,000
```

Token counts come from the provider's own usage report, normalised across SDK versions
(`promptTokens`/`completionTokens` and `inputTokens`/`outputTokens` are both read; a
total-only report is split rather than treated as output-only). A model without a price
entry reports `null` instead of a guess.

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

## Reproducing a published number

1. Check the metric definition above matches the one you are comparing against — in
   particular whether grouping accuracy is the strict or the overlap-tolerant variant.
2. Check the corpus and annotation release.
3. Check whether the number is a macro or micro average.
4. Check the model and its price table entry, for cost.

If any of the four differs, the numbers are not comparable and should not be placed in the
same table.
