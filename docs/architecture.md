# Architecture

## The shape of the thing

```
                    ┌──────────────────────────────────────────┐
   log line  ──────▶│  data plane  (no network, no tokens)     │
                    │  tokenize → mask → prefix tree → cluster │
                    └───────────────┬──────────────────────────┘
                                    │ placed?  ── yes ──▶ template + event id
                                    │ no
                                    ▼
                    ┌──────────────────────────────────────────┐
                    │  control plane  (optional, injected)     │
                    │  miss resolution → adoption gates        │
                    └───────────────┬──────────────────────────┘
                                    │ write-through
                                    ▼
                    ┌──────────────────────────────────────────┐
                    │  template memory  (authority)            │
                    │  strict / loose lookup, stable ids        │
                    └───────────────┬──────────────────────────┘
                                    ▼
                    classification (severity, category) → aggregation (windows)
```

## Why two planes

A prefix tree is excellent at the thing it does: absorb a line into an existing structure
in microseconds, with no model and no state beyond its own tree. It is bad at placing a
group whose shape it has never seen, and that is the one job the control plane does;
nothing else is delegated to it. A model may only widen a template when it can license
every literal it erases, so it cannot trade an event word for a wildcard.

The split is also the cost model. The data plane answers the large majority of lines for
free; the control plane is paid per round-trip and bounded by configuration, so cost is a
design parameter rather than a surprise on the invoice.

## Module map

| Directory                                    | Responsibility                                                  | Deterministic |
| -------------------------------------------- | --------------------------------------------------------------- | :-----------: |
| `pipeline/`                                  | the facade, layer config, persistence, stats                    |      yes      |
| `data/`                                      | `DrainDataPlane`: tokenize, mask, cluster, retemplate           |      yes      |
| `masking/`                                   | ordered masking instructions, specificity-first                 |      yes      |
| `templating/`                                | placeholder grammar, abstract form, regex + token-level matching |      yes      |
| `cache/`                                     | `TemplateRegistry` (authority), trie cache, RAG retriever       |      yes      |
| `control/`                                   | miss accumulation, partitioning, sampling, batching, ledger     |    partly     |
| `llm/`                                       | the provider contracts                                          |       —       |
| `classification/`                            | severity and category                                           |      yes      |
| `aggregation/`                               | windowing, snapshots, anomaly hooks                             |      yes      |
| `evaluation/`                                | TA-Eval-Rep metrics, dataset loading                            |      yes      |
| `benchmark/`                                 | cost model, leaderboard, ablation arithmetic, suite runner      |      yes      |
| `preprocessing/`                             | language detection, tokenizers, structured extraction, adapters |      yes      |
| `embedding/`                                 | providers, TF-IDF fallback, similarity                          |      yes      |
| `granularity/`, `optimization/`, `learning/` | calibration, config search, feedback                            |      yes      |

Only `control/` touches a model, and only when one is injected.

## Invariants

These are the rules the code is held to. Each exists because breaking it produced a real,
measured defect.

1. **Template memory is the authority; the tree is an index.** A line whose template is
   already known must never become a model call, even if the tree misses it (a widened
   template or an evicted cluster can cause that).
2. **One budget authority.** The guard is consulted at exactly one boundary — the head of
   a control-plane batch — so a refusal is counted once.
3. **Abstract identity is stable.** Placeholder _types_ may be refined; the `<*>`
   identity may not change, or aggregation would split one event into two.
4. **A widening is monotone and licensed.** An answer may add placeholders, never remove
   them, and may erase a literal only when the masking chain reads it as a value or it
   carries a digit. Coverage alone cannot enforce this (`user <*>` and `user root` both
   explain a cluster of `user root`), so the placeholder count and the literal gate decide.
5. **A partial answer degrades to no answer.** A group the model did not answer keeps its
   deterministic template; it never borrows a neighbour's answer.
6. **Cost is measured, not estimated.** Token counts come from the provider's usage report,
   attributed per call, and an unpriced model reports `null` rather than a guess.
7. **A batch settles before it answers.** `parseBatch` runs its deterministic stages (event
   separation, frame completion, span collapse, sibling vocabulary) and then re-reads every line
   from the settled memory. A stage that writes without invalidating the answers makes the result
   depend on arrival order, which is the one thing a parser must not do.
8. **Masking is ordered specificity-first** and frozen against runtime reordering, because
   instructions apply sequentially: a broad numeric rule placed early makes a narrower one
   unreachable (`blk_123` became `blk_<NUM>` instead of `<BLOCK_ID>`).

## Extension points

Everything is constructor-injected; nothing is imported as a singleton.

| You want to replace    | Provide                                                                     |
| ---------------------- | --------------------------------------------------------------------------- |
| the model              | an `ILLMProvider` (optionally `IBatchLLMProvider`)                          |
| embeddings             | an `IEmbeddingProvider`                                                     |
| routing between models | a `ModelRouter`                                                             |
| log input parsing      | a `LogInputAdapter` (`Syslog`, `Apache`, `Json`, `AutoDetect`, or your own) |
| language tokenisation  | an `ITokenizer`                                                             |
| variable typing        | a `VariableTypeClassifier`                                                  |
| classification         | `SeverityClassifier`, `CategoryClassifier` (extensible rules)               |
| persistence            | an `IPersistenceProvider` (sync or async: file, IndexedDB, Postgres, Redis, S3) via `persist()` / `restore()` |

The core package imports no Node built-ins, so the same pipeline runs in a browser, a
worker, Deno and Bun. Platform I/O lives in the sibling packages (`node`, `browser`,
`server`, `cli`).

## Failure behaviour

| Failure                            | Behaviour                                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| No provider injected               | data plane only; zero cost, no calls                                                           |
| Provider throws on a miss batch    | the batch is recorded as failed, the deterministic template stays, the pipeline keeps serving  |
| Provider returns an empty template | that group keeps its deterministic template                                                    |
| Provider returns a malformed batch | answers are aligned by declared index; invalid, duplicate and out-of-range indexes are dropped |
| Budget exhausted                   | further calls are refused and counted in `stats.budgetExhausted`                               |
| Cluster evicted by LRU             | template memory still answers; the tree re-learns on demand                                    |
| Line exceeds the regex engine's size limits | matched token-wise by `TokenTemplateMatcher`; parameters extracted by token alignment; no exception |

## Testing strategy

- **Differential tests against a reference implementation.** The metric module replays
  golden cases produced by a transcription of the Python evaluator, so the numbers mean the
  same thing they mean in the literature.
- **Real algorithms instead of mocks.** Test providers compute templates with a genuine
  algorithm (position-wise unison, lexicon-driven widening), so a test exercises the same
  path a network provider would.
- **Coverage gates per package, 95% on statements, branches, functions and lines**, in CI.
- **Benchmarks as tests.** `benchmark/` is type-checked and linted as part of `pnpm ci`, and
  the ablation arithmetic is unit-tested so a table cannot be produced by broken sums.
