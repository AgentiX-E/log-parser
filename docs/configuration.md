# Configuration

Every option below is part of `LogParserPipelineConfig`. Anything you omit keeps the
default shown, and the same option can be given as a `layers` override when you prefer to
think in terms of planes.

## Constructor

```ts
const pipeline = new LogParserPipeline({
  llmProvider,          // optional: no provider = no network, no cost
  embeddingProvider,    // optional: defaults to built-in TF-IDF
  adapter,              // optional: extract the payload from a structured line
  tokenizer,            // optional: segment text that has no spaces
  classifier,           // optional: attach a type to each extracted parameter
  drain: { ... },       // data-plane tuning
  persistence,          // optional: host store for persist() / restore()
  layers: { ... },      // plane-level configuration
  ledgerCapacity: 1000, // how many call records the token ledger keeps
  pricing: { ... },     // per-model prices, used for $/1k lines
});
```

## Data plane (`drain`)

| Option                                               |   Default | What it does                                                                                                                                                                                                                             |
| ---------------------------------------------------- | --------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`                                             | `'Drain'` | Clustering algorithm.                                                                                                                                                                                                                    |
| `simTh`                                              |     `0.7` | Similarity needed to join an existing cluster. Higher = fewer merges.                                                                                                                                                                    |
| `depth`                                              |       `4` | Prefix-tree depth (minimum 3).                                                                                                                                                                                                           |
| `maxChildren`                                        |     `100` | Fan-out per level.                                                                                                                                                                                                                       |
| `maxClusters`                                        |    `null` | LRU ceiling on clusters; `null` = unlimited.                                                                                                                                                                                             |
| `extendedMasking`                                    |    `true` | The measured chain (see below). On by default: worth 23.6pp of macro FTA over 16 corpora against the basic chain.                                                                                                                        |
| `disableMasking`                                     |   `false` | Turns all masking off. Almost always wrong: it costs parsing accuracy.                                                                                                                                                                   |
| `maskingInstructions`                                |         — | Your own ordered chain, applied instead of either preset. `[]` means no masking.                                                                                                                                                         |
| `enableAELSimilarity`                                |   `false` | Cluster merging by aggregate similarity.                                                                                                                                                                                                 |
| `maxDiffRatio`                                       |         — | How much two members may differ before a merge is refused.                                                                                                                                                                               |
| `enableAdjacentFusion`                               |   `false` | Fuse adjacent placeholders.                                                                                                                                                                                                              |
| `enableParamBinning`                                 |    `true` | Bin the prefix tree's root layer by parameter count. Worth +0.7pp macro FTA (Proxifier +7.4, OpenStack −0.9).                                                                                                                            |
| `enableAffixPreserving`                              |   `false` | Keep affixes attached to placeholders (`core.<NUM>`).                                                                                                                                                                                    |
| `enableClusterMerge`                                 |   `false` | Enable the AEL merge pass.                                                                                                                                                                                                               |
| `clusterMergePercent`                                |         — | Share of clusters the merge pass may touch.                                                                                                                                                                                              |
| `drainExtraDelimiters`                               |         — | Additional delimiters, for formats with unusual punctuation.                                                                                                                                                                             |
| `layers.dataPlane.templateEnrichment.enabled`        |    `true` | Keep the literal frame a wildcard would discard (see below). Deterministic, zero tokens.                                                                                                                                                 |
| `layers.dataPlane.templateEnrichment.bracketFrame`   |    `true` | Keep a `[`…`]` pair every member of a position shares, and read what is inside it as the value. Worth +0.14pp FTA (Thunderbird +2.0).                                                                                                    |
| `layers.dataPlane.eventSeparation.witnessLiteral`    |    `true` | Keep a keyed literal the majority spells when every other spelling reaches through a placeholder. Worth +0.37pp PA, +0.37pp GA, +0.03pp FTA (Linux PA +5.9).                                                                             |
| `layers.dataPlane.eventSeparation.wordVocabulary`    |    `true` | Read a cluster's second closed vocabulary as text when every spelling is a name and the two positions are in bijection. Worth +0.27pp PA, +0.32pp GA, +0.50pp FTA (Hadoop FTA 62.8 → 70.1); no corpus lower.                             |
| `layers.dataPlane.eventSeparation.digitVocabulary`   |    `true` | Read a closed vocabulary of letter-led names carrying a digit as text below the minority floor, with every alternative still seen twice. Worth +0.28pp GA, +0.28pp PA, +0.29pp FTA (HPC FTA 78.7 → 83.3); fifteen corpora bit-identical. |
| `layers.dataPlane.eventSeparation.keyedBracketFrame` |    `true` | Read a keyed vocabulary as text when every spelling is a word inside a `[`…`]` frame (Mac `platformWoWEnable: WWEN[disable                                                                                                               | enable]`); plain-word keyed values stay `<*>`. Worth +0.09pp GA, +0.09pp PA, +0.03pp FTA (Mac GA 83.0 → 84.4, FTA 67.2 → 67.7); fifteen corpora bit-identical. |
| `layers.dataPlane.siblingVocabulary.enabled`         |    `true` | Merge a family of one- or two-line spellings of one sentence into the event the annotation writes (see below).                                                                                                                           |

> Masking is the largest deterministic lever: removing the whole chain costs 49.2pp of macro
> FTA over 16 Loghub-2.0 corpora (68.8% → 19.6%), and the least valuable rule still in the chain
> (`BRACKET_ID`) is worth 0.1pp of the mean while being worth 6.2pp on the two corpora that use
> it. Every rule is justified by a per-rule ablation
> (`benchmark/masking-ablation.ts`), which is why `SYSLOG_NUM` is no longer there — it only ever
> cost accuracy. Pass `maskingInstructions` to replace the chain wholesale; `extendedMasking` and
> `disableMasking` are then ignored.
>
> **Order is part of the policy.** The chain runs
> `NUMBER_LIST → USER → URI → HTTP_TARGET → SEQUENCE → PATH → IP → NAMESPACE → LOGGER → QUALIFIER → BUNDLE_CALL → GENERIC_CALL → OBJC_BLOCK → BLOCK_ID → COMPOSITE_ID → BRACKET_ID → UUID → MAC → EMAIL → HEX → HOSTNAME → HOSTNAME (hyphenated) → ALPHA_DATE → DECIMAL → BYTE_AMOUNT → NUM`.
> `NUMBER_LIST` is first because it claims a whole field: `setTodayTotalDetailSteps=1514…##7007##…`
> is one value in the annotation, and after `NUM` has run it is `<NUM>##<NUM>##…` — a span no later
> rule can reassemble. `USER` follows it for the same reason: the name in `for user <name>` is a
> value in all three corpora that write the phrase, and once `HOSTNAME` or `HYPHEN_HOST` has run a
> name that looks like a host is already a different token. `URI` must stay first among the address rules: it claims everything after a `scheme://` as one value, and once `PATH`,
> `IP` or `NUM` has run, those pieces cannot be put back together — `hdfs://10.10.34.11:9000/x`
> becomes `hdfs://<IP>:<NUM>/x` while the annotation writes `hdfs://<*>`. `HTTP_TARGET` must stay
> ahead of `PATH` for the same reason one level down: it claims a request target together with its
> protocol, and after `PATH` has run the target is `<PATH>` and the span is gone. `SEQUENCE` follows
> them and must precede `PATH`/`IP` for the same reason: it claims a run of eight or more tokens that
> share a `letters+digits` prefix (`an14 an15 … an128`), and any rule that rewrites one member at a
> time destroys the run.
> `MAC` sits before `HEX` and `NUM`, because only a rule that can claim the whole address may run
> first; `BYTE_AMOUNT` sits immediately before `NUM`, the rule it exists to pre-empt (a digit run
> followed by a letter is declined by `NUM` on purpose). `ALPHA_DATE` sits before `DECIMAL` for the
> same reason: it claims a _bracketed_ date written in words (`[Sun Dec 04 04:49:06 2005]`), and once
> `NUM` has taken the day, the time and the year, the weekday and the month are literals no later rule
> can absorb — one Apache error-log event then files itself under seven weekday names times twelve
> month names. `PATH` in turn must stay
> ahead of `IP`: a token that begins with `/` is a path, and letting `IP` claim the address first
> leaves a dangling `/` in `src: /<IP>:<NUM>`, which no oracle template contains. Moving `PATH`
> back after `IP` costs 3.3pp of macro FTA in the ablation harness and 4.2pp in the benchmark
> harness, almost all of it on HDFS and Zookeeper.
>
> `DECIMAL` must run before `NUM` and after `IP`: `3.14` is one value, and an integer rule that
> fires first turns it into `<NUM>.<NUM>` — three tokens for one event. It was worth 2.7pp of
> macro FTA when it was added (64.8% → 67.5%), with Android (−1.4pp) and Windows (−2.0pp) losing because their
> annotations treat the point as literal text.
>
> The second `HOSTNAME` entry is the hyphenated rule: `msra-sa-41`, `mesos-slave-07`,
> `kafka-broker-3`. A node name with no domain is the normal spelling for a container or a cluster
> member, and leaving it literal costs a new template per host. It only fires where the token stands
> in an address position (`/` or `:`) and only when the last hyphen segment is numeric; dropping any
> of those three guards cost BGL −5.8pp, HPC −2.1pp and Zookeeper −4.0pp in turn. Measured: macro
> PA 72.4% → 74.4%, Hadoop PA 35.3% → 66.4%, no corpus lower.

### Event separation

A cluster is built by similarity, so statements that differ in one token out of nine land in the
same cluster (0.89 similarity) and the differing literal is wildcarded. When exactly **one**
position carries a closed vocabulary, its values are **unmasked** literals, each occurs at least
three times, the vocabulary is at most eight wide, and the token before it does not end in `:` or
`=` — then the wildcard is standing for a discriminator, not a value, and each spelling keeps its
own template:

```text
10.11.10.1 "GET    /v2/…/servers/detail HTTP/1.1" status: 200 …
10.11.10.1 "POST   /v2/…/os-server-events  HTTP/1.1" status: 200 …
→ <*> "GET <*>"  status: <*> …          (two events, two templates)
→ <*> "POST <*>" status: <*> …
```

Measured over 16 corpora: PA 74.4% → **78.1%**, FTA 69.0% → **71.1%**, OpenStack FTA 67.5% →
92.0%, no corpus lower. The key exclusion is the fourth condition: `EventType: <TYPE>` is a value of
a key and the annotation wildcards it, so a keyed literal is never treated as a discriminator.

Three refinements decide the rest, and each is measured:

| Case                                                    | Evidence                                       | Verdict                                   |
| ------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------- |
| `WindowsUpdateAgent.` ×608, `SPP.` ×1                   | one literal, and one line that is not evidence | **separate** — Windows GA 69.5% → 99.9%   |
| `Failed password` ×127, `Failed none` ×1, 52 user names | one closed vocabulary beside an _open_ one     | **separate** — OpenSSH PA 92.8% → 99.2%   |
| `user cyrus` ×43, `news` ×43, `test` ×36, `root` ×1     | a vocabulary, plus an outlier                  | refuse — splitting costs 122 of 123 lines |

A token that carries a placeholder (`rhost=<IP>`, `<IP>:<NUM>`) is a value under two spellings of
the same masking decision, never a discriminator, and that guard is what a first attempt at the
dominant-literal case lacked (OpenSSH −19.1pp).

A second shape resolves the ambiguity the separator refuses: **two closed vocabularies that move
together**. Hadoop writes `Task Transitioned from NEW to SCHEDULED` and `TaskAttempt
Transitioned from NEW to UNASSIGNED`, and the annotation keeps both words. When every spelling
at every candidate position is a bare word — a name, not a value — and the positions are in
bijection with one another (every `Task` line says `SCHEDULED`), each combination is one event,
so both positions are rendered. Three gates keep that from becoming a grouping loss: the
bijection (independent positions measured GA −2.5pp), full coverage of the varying part of the
shape (a half phrase such as `<*> child processes` is refused, BGL FTA −0.44pp before the
gate), and the keyed-field refusal that already applies to every other reading. Worth **GA
96.03% → 96.35%, PA 88.56% → 88.83%, FTA 79.67% → 80.17%**, Hadoop FTA 62.8% → 70.1%, and no
corpus lower on any metric. Switch: `eventSeparation.wordVocabulary`.

There is one shape that guard is wrong about, and it is the biggest single correction left in the
long tail. When the _majority_ spelling carries no placeholder and every other spelling does, the
two are not two spellings of one masking decision — they differ in kind. Linux writes it on 118
lines:

```text
… tty=NODEVssh ruser= rhost=218.188.2.4   ×117   oracle keeps `tty=NODEVssh`
… tty=:0      ruser= rhost=               ×1     oracle carries this as its own template
```

`tty=NODEVssh` is text and `tty=:0` is a value, so the field keeps its literal for the 117 and the
outlier renders its own spelling. Three gates keep this from reading a _field_ as text: the field
must be keyed (HPC's `"alt0"` against `"SCSI-WWID:…"` is one device name, not text), the minority
must not rival the majority (at 2:1 the position is a field with two spellings), and a bare-word
alternative refuses the pair outright (`tty=ssh` is a vocabulary, and the outlier path decides
those). Worth **PA 88.19% → 88.56%, GA 95.66% → 96.03%, FTA 79.64% → 79.67%**, Linux PA
46.4% → 52.3%, fifteen corpora bit-identical. Switch: `eventSeparation.witnessLiteral`.

```ts
new LogParserPipeline({ layers: { dataPlane: { eventSeparation: { enabled: false } } } });
```

It runs on `parseBatch()`, which is where the lines are in hand; the streaming `parse()` path is
unaffected, and `pipeline.stats.eventsSeparated` reports how many clusters gained a discriminator.

**An empty field.** A `<*>` that _ends_ a keyed token (`rhost=<*>`) stands for the empty value, so a
line that reports nothing after the key still matches, and the event keeps its key frame rather than
decaying to a bare `<*>`. The line then renders the field the way it spelled it:

```text
template   authentication failure; … tty=<*> ruser= rhost=<*>
line       authentication failure; … tty=:0 ruser= rhost=
renders    authentication failure; … tty=:<*> ruser= rhost=
```

Three things are deliberately not part of the reading: a bare `<*>` token still demands a token, a
typed placeholder still refuses the empty string (`<NUM>` is a claim about the value), and a cluster
where _every_ member spells `rhost=` keeps the token as the literal it is. Worth **PA 88.8375% →
88.8406%, FTA 80.5855% → 80.6394%**, fifteen corpora bit-identical, and self-consistency at
**32,000 lines / 0 unmatched**. It rides on the same switch as the witnessed literal
(`eventSeparation.witnessLiteral`), because it is the same reading: a spelling at a position belongs
to the line rather than to the event.

> If a corpus parses badly, run `npx tsx benchmark/pa-diagnosis.ts --datasets <name>` before
> changing a threshold: it attributes every parsing-accuracy loss to `shape`, `over-mask`,
> `under-mask` or `literal`, which is the difference between fixing a mask and retuning a knob.

> `simTh` is the single most consequential knob. Measured over 16 Loghub-2.0 corpora, macro
> FTA runs 63.9% at 0.4, 63.9% at 0.5, 65.1% at 0.6, **67.5% at 0.7** (the default), 67.5% at
> 0.75 and 67.9% at 0.8.
> Raising it helps because over-merging, not under-merging, is the dominant failure mode.
> 0.8 measures highest and is deliberately not the default: OpenSSH holds 60.0% up to 0.80 and
> collapses to 21.8% at 0.85, so the peak sits on a cliff. If your logs have many short messages
> that differ in one word, raise it — and check the cluster count, because that cliff is real.

### Frame completion (`layers.dataPlane.templateEnrichment`)

When a token position varies, Drain replaces the whole token with `<*>`. That is right for a bare
value and wrong for one that carries fixed text:

```text
observed   rhost=10.1.2.3            rhost=intranet.example.com
template   <*>                        ← the `rhost=` frame is gone
expected   rhost=<*>
```

Frame completion puts it back — but only from `key=` frames and from a single-value skeleton that
every recorded observation agrees on, because a frame the evidence does not support is not a frame:

| Observations                     | Result                                          |
| -------------------------------- | ----------------------------------------------- |
| `rhost=<IP>`, `rhost=<HOSTNAME>` | `rhost=<*>`                                     |
| `rhost=<IP>`, `rhost=<HEX>.virtua.com.br` | `rhost=<*>` — a value-text tail is dropped, not the key |
| `<IP>,`, `<HOSTNAME>,`           | `<*>,`                                          |
| `(<IP>)`, `(<HOSTNAME>)`         | `(<*>)`                                         |
| `<NUM>:<NUM>`                    | `<*>` — a shape, not a frame                    |
| `msgid=<<NUM>.x@y>,`             | `<*>` — the masking did not close on a boundary |
| `rhost=<IP>`, `user=<HOSTNAME>`  | `<*>` — the keys disagree                       |
| `[LNKA]`, `[LNKB]`               | `[<*>]` — a pair every member shares            |
| `LNKA:`, `LNKB:`                 | `<*>` — one-sided punctuation is value text     |
| `[]`, `[]`                       | `<*>` — a pair with no value inside is a token  |

The bracket pair is the one piece of punctuation that ships as a frame on its own: it says where
the value both starts and stops, which is the question a key cannot answer for an unmasked value.
A trailing `:` or `]` was measured and refused — Thunderbird lost 1.0pp of FTA and Proxifier 1.6pp
— so the switch covers pairs only (`templateEnrichment.bracketFrame`, worth PA 88.46% → 88.56% and
FTA 79.53% → 79.67%: Thunderbird PA 92.5% → 93.7%, FTA 64.5% → 66.5%).

It is deterministic and free (zero tokens). Measured over 16 corpora: PA 63.8% → 67.4%, FTA
68.1% → 68.2%, grouping unchanged. Every proposal is verified against the cluster's own members
and against sibling events before it is written, and the counters are in `pipeline.stats`
(`frameEnriched`, `frameRefused`). It runs at the end of `parseBatch()`; `parse()` alone has no
membership to reason from and leaves templates as Drain built them.

**Evidence is one masked token vector per distinct shape.** The first version read the cluster's
ordinary member list, which is capped at the first 32 lines that arrived, and those lines need not
represent the cluster: Mac's 66-member `connectx` cluster held 32 `QQ[<NUM>]:` members first, so
frame completion narrowed the program wildcard to `QQ[<*>]:` and the later `Mail[<NUM>]:` members
were answered `null` by the template it had just written. The stage now keeps one cached masked
token vector per distinct shape (at most 128 shapes per canonical cluster) while the line is
parsed, so enrichment reads where the cluster actually goes without masking a member again. A
key-frame suffix that disagrees only because one value carries word text (`rhost=<IP>` against
`rhost=<HEX>.virtua.com.br`) is dropped instead of dropping the key. Measured at full scale on
this commit: Mac unmatched **32 → 1**, Linux **235 → 0**, HPC **375 → 0**, OpenSSH unchanged at 1;
all 16 scored corpora are bit-identical (GA 96.7344% / PA 90.5906% / FTA 81.7589%). The one Mac
line left is the literal-variance outlier (`authorMacBook-Pro` against `calvisitor-…`), which is
the stage that ships off for its benchmark cost.

### Sibling vocabulary (`layers.dataPlane.siblingVocabulary`)

Drain groups by similarity over a fixed-width token vector, so a field one token wide cannot join
the spellings that vary in it:

```text
observed   removing chargen      removing daytime      removing echo      removing ftp
template   removing chargen  …   ← four clusters, four templates, one event
expected   removing <*>
```

The merge is licensed by the _size_ of each spelling rather than by a threshold: a position whose
every spelling is a one- or two-line cluster is a field the masking chain missed, while a spelling
with three lines is a group the annotation may keep (Linux writes `syslogd startup succeeded` twice
per program and keeps every one). Four gates, each paid for by a corpus:

| Gate                                        | Refuses                                                |
| ------------------------------------------- | ------------------------------------------------------ |
| every spelling holds at most two lines      | merging a spelling that is itself a group              |
| the family holds at least four spellings    | a three-spelling field an event legitimately carries   |
| the varying position is not the first token | reading a program name (`syslogd`, `klogd`) as a field |
| the merged template keeps a literal         | `<*> <*> <*>` for Android's one-token method names     |

The largest spelling names the event, the others are aliased onto it, and the merged template is
registered so `match()` answers with it — the same write the span-collapse stage makes. Measured
over 16 corpora: **GA 95.61% → 95.66%, PA 87.04% → 87.09%, FTA 78.03% → 78.43%**, with Zookeeper
FTA 82.4% → 86.6%, Thunderbird +0.8pp GA / +0.8pp PA / +2.4pp FTA, fourteen corpora bit-identical
and none lower. Counters: `stats.siblingFamilies`, `stats.siblingTemplatesMerged`.

### Span collapse (`layers.dataPlane.spanCollapse`)

Drain groups by similarity over a fixed-width token vector, so an event the annotation writes with
one greedy wildcard is split once per rendered width. Proxifier's close event is the clean case —
`0 bytes sent,` and `1,024 bytes (1 KB) sent,` are the same field — and span collapse derives one
`<+>` template for the family, aliasing every cluster onto one event.

Four gates license a merge, each measured: three tokens must agree as anchors; the merge may not add
or remove a **word**; a same-width swap must keep the literal frame (`<*>:<*>` is not `<*>`); and a
family needs three clusters, because one pair is a coincidence. Worth **+2.96pp macro GA and
+1.39pp FTA** at zero tokens with no corpus lower.

`unboundedValueRun` (default `true`) lifts the run's width ceiling for a span that holds **nothing
but values**:

```text
BLOCK* ask 10.251.31.132:50010 to delete blk_-6215004140499604499
BLOCK* ask 10.251.31.132:50010 to delete blk_1 blk_2 … (99 of them)
→ BLOCK* ask <*>:<*> to delete <*>
```

A list is the one span whose length the annotation never respects, and with no word in the span
there is nothing the ceiling protects — it exists to stop wording being absorbed at a distance,
which is what cost BGL 1.0pp of FTA in an earlier round. Worth **FTA 80.17% → 80.59%** with HDFS at
93.3% → 100.0%, fifteen corpora bit-identical. Set it to `false` to price the reading yourself.

```ts
new LogParserPipeline({
  layers: { dataPlane: { spanCollapse: { enabled: true, unboundedValueRun: true } } },
});
```

## Control plane (`layers.controlPlane`)

| Option                               |         Default | What it does                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | --------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                            |          `true` | Master switch. With no provider injected there is nothing to call.                                                                                                                                                                                                                                                |
| `batch.maxSize`                      |            `50` | Misses accumulated before a batch is processed.                                                                                                                                                                                                                                                                   |
| `batch.maxWaitMs`                    |          `5000` | Maximum wait before a partial batch is processed.                                                                                                                                                                                                                                                                 |
| `batch.maxClustersPerCall`           |             `8` | Clusters packed into one model round-trip.                                                                                                                                                                                                                                                                        |
| `batch.maxEstimatedTokensPerCall`    |          `6000` | Prompt-token ceiling per round-trip.                                                                                                                                                                                                                                                                              |
| `partitioning.method`                |      `'dbscan'` | `'dbscan'` groups similar misses; `'single'` treats the batch as one group.                                                                                                                                                                                                                                       |
| `partitioning.dbscan.epsilon`        |           `0.5` | Neighbourhood radius in embedding space.                                                                                                                                                                                                                                                                          |
| `partitioning.dbscan.minPoints`      |             `3` | Minimum points to form a dense region.                                                                                                                                                                                                                                                                            |
| `partitioning.keepNoiseAsSingletons` |          `true` | Keep outliers as their own group instead of dropping them.                                                                                                                                                                                                                                                        |
| `sampling.method`                    | `'entropy-dpp'` | Information-weighted sampling; `'random'` is the baseline.                                                                                                                                                                                                                                                        |
| `sampling.samplesPerBatch`           |             `5` | Samples per group sent to the model.                                                                                                                                                                                                                                                                              |
| `selfReflection.enabled`             |          `true` | Let the model repair its own answer when coverage is low.                                                                                                                                                                                                                                                         |
| `selfReflection.maxIterations`       |             `3` | Cap on repair rounds.                                                                                                                                                                                                                                                                                             |
| `looseMatchPolicy`                   |       `'adopt'` | `'adopt'` accepts a known template on a loose match; `'llm'` asks the model.                                                                                                                                                                                                                                      |
| `narrowOnCompleteEvidence`           |         `false` | Opt-in complete-evidence narrowing: accept a narrower answer when the evidence is the whole cluster and it erases no literal. On the oracle it lifts the ceiling +1.51pp FTA (85.62 → 87.13), but a real model's narrower structured literals cost **2.15pp FTA** (81.91 → 79.76) on 16 corpora, so it ships off. |
| `numberedNamesAreLiterals`           |          `true` | A lowercase word followed by one digit (`eth1`, `sda1`, `vesafb0`) names an instance and is not licensed for erasure by a model answer; multi-digit stems (`storage1231`) and numbers the masker declines (`v2.`, `16K`) stay values. Zero deterministic or ceiling change.                                       |
| `budget.maxCalls`                    |               — | Hard ceiling on model round-trips.                                                                                                                                                                                                                                                                                |
| `budget.maxTotalTokens`              |               — | Hard ceiling on total tokens.                                                                                                                                                                                                                                                                                     |
| `budget.maxTokensPerThousandLines`   |               — | Rate ceiling; the guard refuses when the running rate exceeds it.                                                                                                                                                                                                                                                 |

## Tokenization

| Option                           | Default | What it does                                            |
| -------------------------------- | ------- | ------------------------------------------------------- |
| `tokenization.languageDetection` | `false` | Build the language-aware tokenizer and detect per line. |
| `tokenization.fallbackLanguage`  | `'en'`  | Language assumed when detection is off or inconclusive. |

Both are opt-in. Detection costs a `franc-min` pass per line, and every published number is
a whitespace-split run, so the engine does not pay for it unless asked. An injected
`tokenizer` wins over the layer.

Chinese segmentation uses `nodejieba` when your host has a working binding, and a
whitespace split otherwise; `ChineseTokenizer.getBackend()` tells you which. The native
addon is deliberately not a dependency — it needs a compiled binary, and a package that
hard-depends on one fails to install on hosts without a toolchain.

## Mining text that is not a log

The engine is a template miner for **repeated line-level text**; a log file is the case it is
tuned for, not the only one it accepts. Three injected collaborators decide what "the text"
is, and each is the identity when you omit it — which is why every published number is
unchanged by their existence:

```ts
const pipeline = new LogParserPipeline({
  adapter: new AutoDetectAdapter(), // JSON / syslog / Apache → payload only
  tokenizer: new MultiLangTokenizer(), // segments text that has no spaces
  classifier: new VariableTypeClassifier(), // types each extracted parameter
  drain: { preprocessor: (line) => line.replace(/^\[[0-9]+\]\s*/, '') },
});
```

The chain runs **adapter → tokenizer → preprocessor → masking**. Anything appended to it is
also what template memory compares against, so a `preprocessor` that strips a request id does
not leave the cache looking at text the templates were never built from.

### Placeholders come from the masking chain

A typed placeholder exists because the chain emitted it: `IP`, `NAMESPACE`, `LOGGER`, `QUALIFIER`,
`BLOCK_ID`, `COMPOSITE_ID`, `BRACKET_ID`, `BUNDLE_CALL`, `GENERIC_CALL`, `OBJC_BLOCK`, `HEX`,
`HOSTNAME`, `NUM`, `PATH`, `UUID`, `EMAIL`, `URI`, `MAC`, `SEQUENCE`, `NUMBER_LIST`, `USER`. That vocabulary is the
authority for three things
at once — how a template is abstracted for scoring, how it is compiled into a matcher, and
whether a model answer may be written into a cluster. A custom chain therefore needs no code
change:

```ts
import { MaskingInstruction } from '@agentix-e/drain-ts';

const pipeline = new LogParserPipeline({
  drain: {
    maskingInstructions: [new MaskingInstruction(String.raw`ord_[0-9a-f]{8}`, 'ORDER_ID')],
  },
});
pipeline.placeholderLexicon.has('ORDER_ID'); // true
```

`maskingInstructions` takes drain-ts's **abstract** instruction, not only the regex one, so a
dictionary, a lookup service or a model can mask and the pipeline will recognise whatever name it
declares.

Anything that is **not** in the vocabulary is literal text, including angle brackets that
belong to the data: `at Thread.run(<init>)`, `node-160 <ok>`, `<BODY>`. Treating those as
wildcards would merge two stack frames into one event, so the rule is: a placeholder is a
name the system knows, never a shape that looks like one. A model answer that invents
`<TICKET_KEY>` is normalised to `<*>` before it is installed — the monotone direction, since a
wildcard covers whatever the invented name covered.

> The old split: the compiler that guarded writes knew seven names and required a placeholder
> to be a whole token, while the compiler that matched templates accepted any name and any
> position. On the 14 public Loghub-2.0 corpora, **27.2% of clusters produced a template their
> own write gate refused** (HDFS: 16 of 16) — clusters no model answer could ever repair. One
> vocabulary and one compiler fixed 12.8pp of them; the rest are templates that keep a literal
> from their first line, which is a clustering property, not a grammar one.

#### What a rule may not take

A masking rule replaces text with a placeholder. It may not **remove** the punctuation that frames
that text, because a template that omits a character its own lines carry also admits lines it has
never seen. The `URI` rule is the one place this needed saying: its span runs to the end of the
token, and Hadoop writes its default filesystem inside brackets —

```text
observed   Default file system [hdfs://host-1:9000]
before     Default file system [hdfs://<URI>            ← the `]` was taken with the address
now        Default file system [hdfs://<URI>]           ← the frame stays, the address is a value
```

The test is counting rather than shape: a closing bracket belongs to the value when the value opened
it, and to the line when it did not. `x(y)` keeps its parenthesis, `(x)` does not, and
`a(b)c)` keeps `(` … `)` and leaves the last one to the line. `splitFramingClosers` is exported if
your own chain needs the same decision, and the test suite asserts the invariant for **every rule in
the chain**: masking a probe line never changes its balanced brackets.

## Pricing and cost

`TokenLedger` turns measured tokens into money. Provide `pricing` to price models the
built-in table does not know:

```ts
const pipeline = new LogParserPipeline({
  pricing: {
    'my-model': { inputPerMillion: 0.27, outputPerMillion: 1.1 },
  },
});
```

Unknown models are reported with `costPerThousandLinesUsd: null` rather than a guessed
number: a wrong cost is worse than an absent one.

## Reading back what was resolved

`layers` takes a **deep partial**: you name the switches you want and everything else keeps its
default, at any depth.

```ts
const pipeline = new LogParserPipeline({
  layers: { controlPlane: { partitioning: { dbscan: { epsilon: 0.9 } } } },
});

pipeline.layerConfig.controlPlane.partitioning.dbscan.minPoints; // the default, untouched
pipeline.layerConfig.controlPlane.partitioning.method; // also the default
```

`layerConfig` is the configuration the pipeline _runs_, after defaults and your overrides — which is
the only version of the answer that matters when a switch is on and you cannot tell why. Arrays and
functions replace rather than merge (a tokenizer is a value, not a tree), and `undefined` means
"leave the default alone".

## Persistence

Persistence is a host-supplied `IPersistenceProvider` over `Uint8Array` snapshots; the
methods are sync or async, so embedded stores (file, IndexedDB, memory) and remote ones
(Postgres, Redis, S3) share one contract:

```ts
const pipeline = new LogParserPipeline({ persistence });
await pipeline.restore(); // no-op on a cold start or when no provider is set
pipeline.parse('ERROR disk full');
await pipeline.persist(); // Drain tree, templates, aliases, ledger, counters
```

`LogParserPipeline.restored(config)` is the async factory that loads state before returning,
which is what a remote store needs because a constructor cannot await. Ready-made providers
ship in `@agentix-e/log-parser-node` (`FilePersistence`, `MemoryPersistence`) and
`@agentix-e/log-parser-browser` (`IndexedDBPersistence`). With no provider injected,
`persist()` / `restore()` are safe no-ops and the default path does no I/O. The shipped
providers keep the durability contract: `FilePersistence` writes a temporary file beside the
target and renames it into place, and `IndexedDBPersistence.saveState()` resolves only after the
transaction commits (and `loadState()` refuses a stored value that is not a `Uint8Array`).

For a caller-managed snapshot instead, `serializeState()` is a string and `importState()`
tolerates missing sections, so a snapshot from an older version still loads:

```ts
const state = pipeline.serializeState(); // string
const restored = LogParserPipeline.deserialize(state, config);
```

The snapshot (currently version `2.1.0`) carries everything the pipeline needs to keep making
the same decisions after a restart: the Drain prefix tree itself (not just its clusters), the
template registry with its id counter and hit/lookup counters, cluster aliases and per-cluster
log ids, shape memory (`shapeTokens`, `shapeSignatures`), the variance ledger, claim evidence,
`frameBase`, the granularity calibrator state and the stage counters. Older snapshots still
load: newer fields are optional, and values that fail validation are ignored instead of thrown
away with the whole snapshot. A restored pipeline continues line-for-line identically to one
that was never interrupted. The aggregation detectors keep their own, separately versioned
state — a baseline does not belong in a template snapshot, and
`docs/classification-and-aggregation.md` documents its shape and the fields `fromSnapshot`
refuses.

## What to change first

| Symptom                                  | Change                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Too many near-duplicate templates        | raise `simTh`                                                                                              |
| One template covering unrelated messages | lower `simTh`                                                                                              |
| Wrong constants like `blk_1234`          | turn on `extendedMasking`                                                                                  |
| Cost per 1k lines too high               | raise `batch.maxClustersPerCall`, lower `sampling.samplesPerBatch`, set `budget.maxTokensPerThousandLines` |
| Model never called                       | check that `llmProvider` is set and `controlPlane.enabled` is true                                         |
| Model called too often                   | set `budget.maxCalls` / `budget.maxTokensPerThousandLines`, raise `batch.maxClustersPerCall`               |
