# Glossary

Terms are defined the way this project uses them. Where the literature uses a term
loosely, the stricter meaning is given.

## Logs and templates

**Log line** — a single message as emitted by an application. The unit of input.

**Token** — the result of splitting a line on delimiters. Drain's tree is keyed by token
count, and every masking rule operates on tokens.

**Masking** — replacing a token whose _shape_ is unambiguous (an IP, a UUID, a number, a
path) with a typed placeholder before clustering. Masking is what lets two lines with
different ports cluster together. Rules are applied in order, so they are ordered
specificity-first.

**Placeholder** — a variable position in a template. Two written forms:

- **Typed placeholder** — `<NUM>`, `<IP>`, `<UUID>`, `<PATH>`, `<BLOCK_ID>`, `<COMPOSITE_ID>`, `<NAMESPACE>`, `<LOGGER>`, `<HEX>`,
  `<HOSTNAME>`, `<EMAIL>`, `<TIMESTAMP>`, `<SYSLOG_NUM>`, `<*>`. Carries what kind of
  value sits there.
- **Abstract template** — the same template with every placeholder collapsed to `<*>`. The
  form used for identity and scoring.

**Template** — the constant skeleton of a set of log lines, with placeholders where values
vary.

**Event identity** — the abstract template. Two lines that describe the same kind of thing
share it, regardless of the values they carried.

## Clustering

**Data plane** — the deterministic half of the pipeline: tokenise, mask, cluster, write
through. No network, no tokens.

**Cluster** — a set of lines the prefix tree considers the same shape. Drain keeps one
template per cluster and merges positions as members disagree.

**Prefix tree** — Drain's index. Depth-limited, one layer per token count, each node keyed
by a token.

**Similarity threshold (`simTh`)** — how similar a line must be to join an existing
cluster. The most consequential data-plane knob: raising it reduces over-merging, which
measurement shows is the dominant failure mode.

**Miss** — a line the tree could not place in an existing cluster. Misses are the only
input to miss resolution.

**Discriminator** — a position that is the only one varying in a cluster and whose values are
a small closed vocabulary of _unmasked_ literals. The annotation keeps such a literal, so each
spelling gets its own template (`stored as bytes` vs `stored as values`). Separating it is the
opposite decision to the one below, and the two are told apart by how many lines each spelling
has: a spelling with three lines can be a group, a one-off spelling cannot.

**Witnessed literal** — a keyed field whose majority spelling carries no placeholder while
every other spelling reaches through one (`tty=NODEVssh` ×117 against `tty=:0` ×1). Masking has
already drawn the line between text and value, so the majority keeps its literal and the
dissenting lines render their own spelling. Gated by the key, by a dominance floor and by the
requirement that the minority is a value skin — `tty=ssh` is a vocabulary, not a value, and the
outlier path decides those.

**Bracket frame** — a `[`…`]` (or `(`…`)`) pair every member of a position shares, kept as
structure with the value inside it (`[LNKA]`, `[LNKB]` → `[<*>]`). The masking chain cannot see
it, because it reads one line at a time; the cluster can, because its members disagree only
inside the pair. One-sided punctuation is refused: a trailing `:` or `]` is part of the value's
own text on two measured corpora.

**Word vocabulary** — a closed set of spellings at a position whose every member is a bare
word (`Task`, `SCHEDULED`, `normal`). A word is a name the log says out loud; a number or a
value skin is a value. Two such positions in one cluster are one variable when they are in
bijection — Hadoop's `Task` always says `SCHEDULED`, its `TaskAttempt` always says
`UNASSIGNED` — and then both are text the event keeps, which is how a cluster that the
separator refused as ambiguous is read without losing its grouping.

**Empty value** — a key with nothing after it (`rhost=`). The field is there and holds nothing, which
is one of the renderings a value has, so a `<*>` that ends a keyed token stands for it: the line
matches, the event keeps its key frame, and the line renders the field the way it spelled it. It is
not a licence to drop tokens — a bare `<*>` token still demands one, and `<NUM>` still refuses the
empty string.

**Closer absorption** — a `>` with no matching `<` inside its own token belongs to the value it
follows (`vCores:32>` → `vCores:<*>`). The token owns no opener for the closer, so it cannot be part
of the token's own frame; the annotators read it as trailing punctuation the value run continues
through. Confined to tokens that already hold a value, and to `>`, because `)` and `]` are kept as
text by the same corpora — that is the opposite reading, and it is measured, not assumed.

**Span collapse** — merging the several rendered _widths_ of one event into a single template.
Drain groups by similarity over a fixed-width token vector, so an event whose annotation uses a
greedy wildcard (`0 bytes sent,` against `1,024 bytes (1 KB) sent,`) becomes one cluster per
width. Gated by anchors, by the no-added-word rule, by the literal frame of a same-width swap and
by a family of three clusters.

**Run (`<+>`)** — a placeholder over a _span_ of whitespace tokens, so a template may be narrower
than the lines it admits. It renders as `<*>` (the abstract form the annotation uses), compiles to
one token everywhere else, and matches by partition search rather than by regex.

**Value list** — a span that holds nothing but values (`to delete blk_1 … blk_99`). A list has no
length the annotation respects, so the run's width ceiling does not apply to it, and the value
beside it joins the run because no literal separates them. This is the one span exemption from the
three-token ceiling, and it is what lets HDFS write one template for a family of one queued block
and ninety-nine.

**Sibling vocabulary** — a family of one- or two-line spellings of one sentence
(`removing chargen`, `removing daytime`, …). No similarity threshold can join them, because the
tokens that agree are the minority of a short line, so `parseBatch` merges the family into the
event the annotation writes (`removing <*>`). Gated by the program-name rule, the three-line
floor and the requirement that the merged template keeps a literal.

**Sequence run** — a list of eight or more consecutively numbered siblings sharing a prefix
(`an14 an15 … an128`). It is one value, claimed by the masking chain as a single `SEQUENCE`
token, because no token-shaped rule can express a field that is 115 tokens wide.

**Number list** — a `#`-joined run of numbers in the value of an unspaced `key=` field
(`setTodayTotalDetailSteps=1514…##7007##…`). The separator joins a list, the way `:` joins a MAC,
so the run is one value; the tokenizer would otherwise read six numbers and five literals where the
annotation has one wildcard. The anchor is the corpus's own syntax: the _spaced_ form
(`key = 1514…##7007##…`) is a different annotation and keeps its per-number wildcards.

**User field** — the name in `for user <name>`. It is the one field the chain reads from _wording_
rather than syntax, because three corpora write the phrase and all three annotate the name as a
value (291 lines). The licence is the phrase, not the word: `user=root` stays literal wherever
OpenSSH and Linux write it inside `authentication failure`.

**Grouping accuracy** — did lines that belong together end up together, and only those?
Distinct from parsing accuracy, and they fail independently.

**Parsing accuracy** — is the template _string_ right? A parser can group perfectly and
template badly.

## Control plane

**Control plane** — everything that may call a model. Optional: with no provider injected,
it does nothing and costs nothing.

**Miss resolution** — the stage that turns misses into templates: partition, sample, pack,
call the model, write back.

**Template review** — the stage that adjudicates the literals of clusters that were grouped
correctly. It is the only stage that can turn `user root` into `user <*>`, because such a
cluster never becomes a miss. Answers are validated against the cluster's own members and
may only generalise, never specialise.

**Partitioning** — grouping misses before sampling. `dbscan` finds dense regions in
embedding space; `single` treats the batch as one group.

**Sampling** — choosing which lines represent a group. `entropy-dpp` prefers informative,
diverse lines; `random` is the baseline it is measured against.

**Batching** — packing several groups into one model round-trip, so the system prompt, the
rules and the JSON schema are paid once per pack. The largest single cost lever.

**Self-reflection** — letting the model repair its own answer when the template does not
cover the samples it was given.

**Budget guard** — the single enforcement point for `maxCalls`, `maxTotalTokens` and
`maxTokensPerThousandLines`. Consulted once per batch, so a refusal is counted once.

**Token ledger** — append-only, bounded record of every model call with prompt and
completion tokens separated. The source of every cost number the project reports.

## Matching

**Strict tier** — same structure, same placeholder types.

**Loose tier** — same structure, at least one placeholder type differs (`port <NUM>` vs
`port <IP>`). Accepted for free under `looseMatchPolicy: 'adopt'`.

**Alias** — a mapping from a provisional cluster id to its canonical one, so an event never
appears twice because two clusters converged on the same template.

## Aggregation

**Window** — an epoch-aligned interval. `windowStart` is a multiple of `windowMs`, which is
what makes two processes' windows comparable.

**Silent window** — a window that carried no events. It is still emitted (like a histogram bin
with `min_doc_count: 0`), because a series that omits it cannot distinguish "nothing happened"
from "nothing was reported".

**Signature** — the identity of an event type across windows: the template plus the group-by
values, joined by `\u0000`. Opaque; treat it as a key, not as a display string.

**Baseline** — the learned expectation for one signature: an exponentially weighted mean and
variance over previous windows. Deliberately _not_ updated with the window it is judging.

**Warm-up** — the number of observations a signature needs before it can be judged. Before it
ends, the baseline exists but reports nothing, because a variance estimated from one window is
not a variance.

**Deviation score** — the signed distance between an observation and its baseline, in units of
the standard deviation (with a Poisson-style floor, so a perfectly flat series can still
register a spike). Negative for a drop.

**Novelty** — the first sighting of a type the detector does not remember. A different
question from a deviation, and a different arm of `AggregationSignal`: a first sighting has no
expectation to deviate from, so it carries a count rather than a sigma.

**Retention** — how long a sighting is remembered, measured in **elapsed windows** taken from
the snapshot's geometry rather than in calls. Past it, a type reports as novel again, because
a bounded memory cannot tell "never seen" from "forgotten".

**Seen-set** — the bounded memory behind novelty detection. Bounded in two directions: by
`retentionWindows` (time) and by `maxTracked` (size), where the least recently seen key is the
one dropped.

**Detector snapshot** — the versioned, validated serialization of a detector's state
(`toSnapshot` / `fromSnapshot`). It carries state, not policy: `alpha` and the thresholds stay
with the process that starts, while anything that changes the meaning of a row — such as the
novelty scope — is written down.

## Metrics

Definitions follow the Loghub-2.0 / TA-Eval-Rep evaluator; see
[Evaluation](./evaluation.md) for the formulas.

| Term                       | Means                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| **GA** (grouping accuracy) | share of lines whose oracle group is exactly reproduced                       |
| **FGA**                    | F1 of template-level grouping precision and recall                            |
| **PA** (parsing accuracy)  | share of lines whose template string equals the oracle string                 |
| **PTA**                    | template precision: share of distinct parsed templates that are exactly right |
| **RTA**                    | template recall: share of oracle templates exactly recovered                  |
| **FTA**                    | F1 of PTA and RTA                                                             |
| **tokens/1k**              | prompt + completion tokens per 1,000 processed lines                          |
| **$/1k**                   | cost per 1,000 lines, from the ledger and a price table                       |

## Benchmarking

**Corpus** — a dataset plus its oracle. Provenance is recorded per corpus, because the
Loghub-2.0 corrected annotation and the original Loghub annotation are not interchangeable.

**Oracle** — the human-annotated template for each line.

**Namespace reading** — a name standing where a _call_ begins is a value, not event text. It
covers a bundle id whose entity is one label (`com.apple.Addres(31211)`), a parameterised class used
as a call target (`IOThunderboltSwitch<0>(0x0)::listenerCallback`), a `jvm_` worker id, and a source
file name a host-name rule must not claim (`idotransportmgr.cpp`). The parenthesis is the licence;
the `::` separator on its own is _not_, which is why `CCFile::captureLogRun` stays literal.

**Selector index** — the `__73` in `__73-[NetworkAnalyticsEngine …]_block_invoke`. It belongs to the
method name, so the annotation writes `<*>-[…]`. The `-[` bracket is the licence; an underscored
number anywhere else is still `<NUM>`.

**Ablation** — running the same system with exactly one mechanism switched off, so that
mechanism's contribution is a measured number instead of a claim.

**`removable`** — the verdict an ablation returns when a mechanism's contribution is zero
or negative. Only this verdict authorises deleting code; a mechanism that merely _looks_
useless does not.

**SOTA gap** — the difference between the best measured configuration and the best published
number, reported per metric and per dataset rather than as one average.
