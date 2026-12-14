# Concepts

## Log line, template, event

A **log line** is what the application printed. A **template** is the constant skeleton
of that line with its varying parts replaced by placeholders:

```
2026-12-12 08:31:02 ERROR connection refused on port 5432
                    ↓
ERROR connection refused on port <NUM>
```

The **event identity** is the abstract form of the template, where every placeholder
becomes `<*>`: `ERROR connection refused on port <*>`. Two lines share an event identity
when they describe the same kind of thing, no matter which values they carried. Counting
events, alerting on them, and diffing templates across releases all key off this identity.

Two placeholder forms exist and both matter:

| Form     | Example                             | Use                                                                                            |
| -------- | ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| Typed    | `<NUM>`, `<IP>`, `<UUID>`, `<PATH>` | Tells you _what kind of value_ was there; useful for extraction and for rules.                 |
| Abstract | `<*>`                               | Identity. Survives a change in placeholder type, so a refinement never splits an event in two. |

## Two different problems: grouping and parsing

The literature conflates them and so do most implementations. They fail for unrelated
reasons, and a single accuracy number hides which one is broken.

- **Grouping** asks: did lines that belong together end up together, and only those? A
  parser can group perfectly and template badly — Drain reaches 99.8% grouping accuracy on
  HDFS while scoring 0% on parsing, because it produced `for block blk_<NUM>` where the
  annotation says `for block <*>`.
- **Parsing** asks: is the template _string_ right? This is where a heuristic hits its
  ceiling: up to 65.8% of the annotated wildcards in Hadoop take a single observed value
  inside their own group, so no frequency-based method can tell them from literals. Only
  knowledge — that `root` is a user name, that `checkout` is a service — can.

`log-parser` reports both, separately. See [Evaluation](./evaluation.md).

## The data plane

The data plane is `@agentix-e/drain-ts`: a prefix tree keyed by token count, with masking.

1. **Tokenize.** Split on delimiters.
2. **Mask.** Replace values whose _shape_ is unambiguous — IPs, UUIDs, numbers, block ids,
   paths, hex — with typed placeholders _before_ clustering. Masking is what lets two
   lines with different ports cluster together.
3. **Place.** Walk the tree to the layer for this token count, then find the most similar
   cluster. If similarity clears `simTh`, the line joins that cluster; otherwise it starts
   a new one.
4. **Template.** A cluster's template is the position-wise merge of its members: a position
   becomes a placeholder as soon as two members disagree there.

The data plane needs no network, no model and no state beyond its own tree. That is why it
answers the large majority of lines for free, and why the control plane exists only for
the residue.

## What a miss is, and what it is not

A **miss** is a line the tree could not place in an existing cluster. Misses are batched,
partitioned (DBSCAN), sampled (information-weighted), packed into one or more model
round-trips, and the resulting templates are written back into both the tree and template
memory.

A miss is _not_ the same as a wrong template. A cluster Drain placed correctly is never
revisited by a model: the control plane only resolves misses, and a model answer may only
widen a literal the masking chain reads as a value or one that carries a digit.

## Three match tiers

Lookup happens in a fixed order, cheapest and most certain first:

| Tier       | Accepts                                               | Why it exists                                                                         |
| ---------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Strict** | Same structure, same placeholder types                | The common case; exact memory hit.                                                    |
| **Loose**  | Same structure, at least one placeholder type differs | `port <NUM>` vs `port <IP>` is the same event. Costs nothing and avoids a model call. |
| **Drain**  | The tree says it belongs to a cluster                 | Fast grouping for lines whose template was never registered.                          |
| **Model**  | Everything else                                       | Only when a provider is configured and the budget allows.                             |

The loose tier is configurable: `looseMatchPolicy: 'adopt'` (default) accepts the known
template, `'llm'` queues the line for the model instead.

`parse()` and `match()` read the same tiers. That is a contract rather than a detail: a consumer
that parses in one process and classifies in another must get the same event, so a line admitted by
the loose tier in `parse()` is admitted by `match()` too — through the registry when the template was
registered, and through structural recall when it was not. Behind both sits a final structural tier
that answers whenever the data plane's own matcher declines: it reads the template the way the
template is written (same token count, same literals, a placeholder accepting what its own type
accepts), which is what keeps `match()` from contradicting `parse()` on a line the pipeline has
already templated.

## Cost model

In order of impact:

1. **Masking and the prefix tree.** Most lines never leave the data plane.
2. **Batching.** Several clusters per model round-trip, so the system prompt, the rules and
   the JSON schema are paid once per pack instead of once per cluster.
3. **Sampling.** A cluster is represented by a few diverse lines, not by all of them.
4. **Pack bounds.** `batch.maxClustersPerCall` and `sampling.samplesPerBatch` decide how
   many clusters and lines share one round-trip, which is where the prompt cost is paid.
5. **Budget.** `controlPlane.budget` refuses calls past a ceiling; refusals are counted in
   `stats.budgetExhausted` rather than silently swallowed.

Everything the model spends is recorded in a token ledger, per call, with prompt and
completion tokens separated, so `stats.costPerThousandLinesUsd` is a measurement and not
an estimate.

## Determinism

Given the same lines and the same configuration, the data plane produces the same
templates in the same order. The control plane adds model non-determinism, but the
_acceptance_ rules are deterministic: an answer is installed only if it clears fixed
thresholds and explains the cluster's own members. Two runs with the same model can
differ; two runs with no model cannot.
