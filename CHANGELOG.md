# Changelog

## [Unreleased]

## [1.4.0] — 2026-12-24

### Added — isolated sessions and the integration contract

- **`LogParserPipeline.createSession()` returns an independent pipeline with the same
  configuration and no learned state.** A pipeline is stateful by design: templates,
  cluster evidence, statistics and the `drain-loose` → `drain-strict` move all depend on
  earlier lines, so two streams sharing an instance observe each other's history. The
  session keeps only a shallow snapshot of the construction-time configuration (later
  caller mutation cannot change what a session rebuilds) and the injected collaborators,
  and starts with empty registries, evidence, counters and queues. Use it per request or
  per replay when reproducible output matters.
- **`docs/integration-contracts.md` documents the contract**: pipeline statefulness and
  session isolation, deterministic output fields, novelty/baseline detector snapshots,
  category guidance, zero-token reproduction, Node streaming/persistence and the browser
  worker protocol. **`examples/streaming.mjs`** runs bounded batched streaming, session
  replay and snapshot resume as part of `pnpm example` in CI.

### Added — context-anchored masking and paired-literal separation

- **The masking chain now carries 174 instructions** (from 123), each anchored on the
  phrase or shape that fixes the field: Android window/process/service identities and
  package user suffixes, Windows CSI client ids, Mac object pointers and IOKit fields,
  kernel/resolver/console/PCI/RAID lines, Hadoop block-pool ids and `jar:file:` archive
  URIs, dash-separated hardware addresses, bare Android class tokens and compound
  durations (`+1s0ms`, `1h30m`, `2m30s`). `PlaceholderLexicon`'s `BLOCK_ID` pattern now
  accepts underscore-joined block suffixes (`blk_…_…`).
- **`eventSeparation.pairedLiteral` (default on) splits a two-member cluster whose only
  difference is event text**: a word pair (`Finished` / `Started`), a qualified name
  beside an unqualified one, or a keyed scalar (`expand=true` / `expand=false`,
  `phoneId=<NUM>` / `retVal=true`). Digit-bearing names and a value with two skins stay
  one event.

### Fixed — literal licences follow the member line

- **`isWidening` judges a literal against the line it came from.** The gate receives the
  cluster's member lines (`LiteralEvidenceContext`), and a token the masker reads as a
  value on its own (a hostname, an interface) is only licensed when the member line
  itself masks it. `erasedLiterals()` matches the proposal's wildcard captures against
  the concrete witness instead of testing substring containment, and returns the whole
  literal chunk a wildcard touches, so a hyphen inside a prefix no longer licenses a
  rewrite of the fields after it and a numbered name is always judged whole.
- **Value-majority keyed fields keep literal-witness outliers.**
  `isLiteralWitnessedValue()` admits a rare literal spelling of a keyed field when the
  majority spelling is a placeholder for the same key and every literal repeats with
  enough sightings and dominance — Linux's `user=<USER>` beside `user=guest` and
  `user=test` — while a masked shape with two skins stays one value.
- **Slash-joined quantities (`4G/4G`) and dotted qualified names stay whole**: they are
  excluded from the digit licence, and a numbered name carrying trailing punctuation is
  read with that punctuation rather than split.

### Changed — benchmark tooling, published figures and dependencies

- **Deterministic 16-corpus macro (32,000 lines, zero tokens): GA 99.96% / FGA 99.39% /
  PA 99.93% / PTA 98.90% / RTA 99.45% / FTA 99.16%**, equal to the oracle ceiling.
  Wrong lines fall 123 → 21 (16 shape, 5 literal); reachability now reports 0 reachable
  and 2 annotation conflicts (a raw token the corpus annotates two ways), with the
  conflicting lines gated in `verify:diagnostics`. The hybrid path repeats bit-identically
  across three passes at 9,818.6 tokens/1k and stays unselected over the zero-token
  engine.
- **The benchmark tooling adds the parallel zero-token runner** (`benchmark/parallel-jobs.ts`,
  17 independent jobs in a bounded worker pool pinned to two workers in CI), the masking
  ablation sharded by mask name and asserted against the deterministic engine
  (`verify:masking`), the rare-group macro excluding empty strata, and an accuracy-cost
  chart claim gate in `verify:numbers`.
- **`@agentix-e/log-parser-cli` now depends on `commander ^14.0.3`** (from `^13.0.0`);
  root `papaparse` is `^5.7.2`.

## [1.3.0] — 2026-12-17

### Added — masking rules for the m26 SOTA pass

- **The masking chain now covers 123 instructions** (from 107), closing the remaining
  token shapes where the annotation keeps a value together: BSSID colon groups after
  `bssid` (`5c:50:15:4c:18:13` → `<NUM>:<NUM>:<NUM>:<NUM>`), `mLctn(...)` location
  arguments, `getKey = ...` intent values, quoted parentheses after `Code=<n> "("`,
  Android package-qualified class names before `@`/`$`, bracketed identifiers with a
  leading digit or an underscore but no `0x` hex, underscore version strings
  (`dquot_6.5.1`), indexed keyed decimals (`x[0]=317.0`), and `rpc.*` hostname
  exclusions (`rpc.statd`, `rpc.idmapd` stay literal).
- **`PlaceholderLexicon` covers the new mask names** (`COMPOSITE_ID`, `INTENT_VALUE`
  additions are typed and resolved through the same registry).

### Fixed — bracket absorption and discriminator separation for the m26 pass

- **`CloserAbsorption` keeps a `>` that has no literal opener and does not touch a
  placeholder** (`H:[NSTextField:<HEX>]>` now keeps its closing bracket, while
  `<list:<NUM>>>` still collapses correctly).
- **The event discriminator handles inline keyed words, 1/1 word pairs, and small
  `driver` vocabularies** (`action=ACTION_DOWN,`, `driver usbfs/hub/hiddev/usbhid`),
  and `consolidate()` requires at least two recording members rather than three.
- **All sixteen corpora were ablated after every rule**; the final pass has zero
  per-corpus regressions against m25.

### Added — masking rules for the m25 SOTA pass

- **The deterministic masking chain now covers 107 instructions** (from 78), closing the
  annotation-shaped fields where a literal value crossed several tokens: embedded syslog dates
  after `at` (`connection from … at Fri Jun 17 07:07:00 2005` → `<URI>:<URI>:<URI>`), the
  parenthesised client host of a connection line, bracketed IPv6 addresses beside interface names
  (`en0 (<URI>)`), UUID groups, Android `ComponentInfo{…}` bodies and Intent `cat=[…]` lists,
  V8 surface names and `called by` tails, sandbox `mach-lookup` services, cron `CMD (…)`
  single-letter arguments, interface/driver-probe/temperature/storage-node/reqpath/core-path
  fields, and status-date timestamps.
- **The masking table fixes two escaping defects** that silently prevented rules from matching:
  the Windows servicing-stack core path and perf-trace timestamp regexes used a non-raw string
  with double backslashes, and the USBMSC tail looked for a word boundary after `:`.
- **`HOSTNAME_MASK` keeps its context exclusions** (`mach-lookup `, `endpoint "`, `owner: `,
  `Domain=`, `getBinderPackageName packageName = `) while the newly scoped rules claim the
  address itself, so `com.apple.*` service names are no longer swallowed as hostnames.
- **`PlaceholderLexicon` registers the five new mask names** (`FIELD_VALUE`, `INTENT_VALUE`,
  `QUOTED_VALUE`, `LITERAL_VALUE`, `HOST_PAIR`) so every emitted placeholder has a typed
  definition.

### Fixed — discriminator and template-frame readings for the m25 pass

- **The pipeline keeps closed word vocabularies that move independently at a pair of positions**
  (Mac `IOPMPowerSource` fields, Zookeeper `LOOKING`/`LEADING` state pairs), a keyed skeleton word
  with numeric placeholders (Mac `AuthFail:sts:<*>_rsn:<*>`), a named symbol pair with a trailing
  placeholder (`__tcp_connection_….<*>`), and direction-axis vocabularies that include a rare
  spelling (`z+`/`x+`/`y-`). It also recognises digit-bearing names in a paired vocabulary and
  ignores positions whose spellings collapse to one literal skeleton.
- **`TemplateFrame` treats `}` and `.` as delimiters** and keeps a sentence-ending period only
  when the token before it has no literal letter, while never splitting a closer `)` away from
  its opener (`chdir(<PATH>)` and `open(/tmp)` stay distinct).
- **The Linux host-connection family is normalised by masking rather than clustering**: 909
  `connection from <*> (<*>) at <*>:<*>:<*>` lines now share the annotation's template, lifting
  Linux PA from 52.35% to 97.80% with no corpus regression.

### Changed — benchmark documentation and baselines

- **Deterministic 16-corpus macro: GA 98.12% / PA 99.62% / PTA 96.01% / RTA 96.19% / FTA 96.09%**
  (m25: GA 98.02% / PA 99.34% / PTA 93.18% / RTA 92.75% / FTA 92.95%; from GA 97.68% / PA 95.98% /
  PTA 91.05% / RTA 90.81% / FTA 90.91% before m25); shared 14-corpus macro
  **GA 97.87% / PA 99.63% / FTA 96.32%**.
- Regenerated paired-bootstrap, VarParser protocol-parity, per-corpus head-to-head ledgers and
  accuracy-cost charts; `offline-competitor.json` now carries the engine side re-measured on the
  same predictions; README and `docs/evaluation.md` updated to the new figures.

## [1.2.0] — 2026-12-17

### Fixed — published packages did not declare the Node.js runtime they require

- **All seven package manifests now declare `engines.node: ">=22.0.0"`.** The READMEs and
  launch documentation promise Node 22+, but only the private root manifest carried the field,
  so npm installed the packages on older runtimes without warning and the binary ran until a
  Node 22 API failed. `scripts/verify-pack.mjs` now asserts every packed manifest matches the
  root `engines.node` so a new package cannot omit it.

### Fixed — the release workflow published unresolvable workspace dependencies to a mirror

- **`npm publish` in `release.yml` did not rewrite `workspace:` protocols.** The workflow changed
  into each package directory and called `npm publish`; unlike `pnpm pack` / `pnpm publish`, npm
  packs `package.json` verbatim, so the published tarballs carried
  `"@agentix-e/log-parser-core": "workspace:*"` and could not be installed by any consumer. The
  publish job now runs `pnpm pack` (which rewrites workspace specs to the concrete version),
  refuses to publish a tarball whose manifest still contains `workspace:`, and passes the packed
  tarball to `npm publish`; the quality job also runs `pnpm pack:verify`.
- **The release job inherited the repository's Tencent npm mirror.** `.npmrc` pins
  `registry=https://mirrors.tencent.com/npm/` for local installs, which project-level config
  outranks the user-level config `setup-node` writes; both `npm view` and `npm publish` would
  therefore have targeted the mirror rather than `registry.npmjs.org` (and OIDC trusted publishing
  only accepts the public registry). The publish job now sets
  `NPM_CONFIG_REGISTRY=https://registry.npmjs.org`.

### Fixed — code-scanning findings in the identifier classifier and Markdown escaping

- **`RareGroupAugmenter`'s identifier pattern backtracked quadratically.** The pattern
  `^[A-Za-z][A-Za-z0-9._:-]*\d[A-Za-z0-9._:-]*$` split one character class around `\d`, so a
  long token that fails the final anchor (e.g. `A` followed by 40,000 zeros and `!`) explored
  every split point before rejecting it (~0.84 s measured; `js/polynomial-redos`). The pattern
  now matches the character class once and checks for a digit with a linear scan, preserving the
  exact accepted language (letter-led, at least one digit). A regression test rejects the long
  token under 250 ms (`tests/evaluation/RareGroupAugmenter.test.ts`, +1 test).
- **The semantic-judge Markdown table escaped `|` but not `\`.** A template ending in a literal
  backslash before a pipe produced `\|`, which Markdown reads as an escaped pipe and lets the
  cell split; `tableCell()` now escapes backslashes before pipes (`js/incomplete-sanitization`).
  The report test asserts both separators survive
  (`benchmark/semantic-judge.test.ts`, +1 assertion).

### Fixed — user-guide examples and links now match the shipped API

- **The core README documented constructors and results that do not exist.** `GranularityDistance`
  was shown with a `{ preference }` constructor argument and string arguments to `compute()`
  although the constructor takes none and `compute()` takes two token arrays; `ConfigAutoTuner` was
  shown with `{ dataset, groundTruth, maxEvals }` / `result.bestPTA` although it takes `{ logs,
groundTruth }` and `tune()` accepts `maxIterations` and returns `bestPta`; `WeeklyReplay` was
  shown with `{ pipeline, dataset, threshold }` / `result.pta` / `needsRetuning` although it takes
  `(previousConfig?, options?)` and `run(logs, groundTruth?)` returns `ptaDelta` / `changed`. The
  quick-start comments also named a nonexistent `missCount` statistic, source `"drain"` (the real
  sources are `drain-strict` / `drain-loose`), and `"llm"` (now `llm-extracted`); the classifier
  types list omitted `HEX` and `URL`; the TF-IDF similarity comment said `~0.92` where the example
  yields `0.82`; `Evaluator` was described as a 1:1 LogPAI port rather than the TA-Eval-Rep scoring
  suite; and the install line required a transitive `drain-ts` install.
- **The CLI README showed output from an older envelope-preserving template.** The parse example
  now shows the JSON the CLI actually prints (`logId` as a string, the adapter-extracted
  `GET <PATH> HTTP/<NUM> <NUM> <NUM>` template, and `drain-loose` / `drain-strict` sources), the
  stats example lists real `PipelineStats` fields, the help block includes the matching usage and
  commands, and the global install no longer asks for packages the CLI already depends on.
- **The root README, quickstart and classification guide contained stale snippets.**
  `createServer()` was followed by a nonexistent `server.listen()` (the instance exposes
  `start()` / `stop()`); the quickstart printed `snapshot.groups` where the snapshot carries
  `buckets` and its first-line template omitted the timestamp placeholders; the classification
  example reported `source: 'field'` for a JSON level field where the classifier reports
  `'token'`, and a category confidence of `0.8` where the example scores `0.5`. The root
  quick-start parse example used the first line's retained literal with `drain-strict` instead of
  the actual `drain-loose` output.
- **Server, LLM and Node READMEs were corrected.** The server example response now carries the
  timestamp placeholders and a 32-hex trace id, its install line limits itself to the actual
  peer dependencies (`fastify`, `pino`); the LLM result table documents `usage` instead of a
  nonexistent `tokens` field; the Node README no longer claims the stream adapter accepts
  encoding options. Every package README's license badge now links the `master` branch that holds
  `LICENSE` instead of a nonexistent `main` path.
- **Regression tests pin the examples to the engine output.**
  `tests/documentation/readme-examples.test.ts` (+5 tests) asserts the license target, executes
  the documented `GranularityDistance` / `ConfigAutoTuner` / `WeeklyReplay` calls, compares the
  quickstart/classification comments against live classifier and aggregator output, and
  `packages/log-parser-cli/tests/readme.test.ts` (+2 tests) pins the CLI output sample and stats
  fields.

### Fixed — four public options that were accepted and then ignored

- **`GranularityDistance` ignored `GranularityConfig.customPenalties`.** The field was part of
  the exported configuration type but `variablePenalty()` only switched on `preference`, so a
  caller who supplied a custom penalty silently measured with the built-in one. A finite penalty in
  `[0, 1]` under the active preference is now used; anything outside that range is ignored so a
  malformed override cannot push the distance outside `[0, 1]`. `GranularityCalibrator.importState`
  now validates the persisted `customPenalties` map the same way (and clones it) rather than
  restoring a map that would poison every later distance (`tests/granularity/`, +4 tests).
- **`AdaptiveLearner` ignored the data plane's configuration.** It started from Drain3's defaults
  (0.4 / 4) regardless of how the drain was configured, so `apply()` with no corrections recorded
  rewrote a drain configured with e.g. `simTh: 0.7` to 0.4, and `reset()` returned to those
  hard-coded values. It now reads `DrainDataPlane.effectiveSimTh` / `effectiveDepth` (new getters
  that expose the defaults in force) at construction and resets to them (`tests/learning/`, +3
  tests).
- **`AdaptiveTemplateCache` accepted a capacity or decay factor that disabled eviction.** `NaN`
  passes the `size > maxEntries` comparison so the cache grew without bound, and a `NaN` decay
  factor made every effective frequency `NaN` so `evict()` never found a victim. The constructor
  now requires a positive integer `maxEntries` and a finite `timeDecayFactor` in `(0, 1]`
  (`tests/cache/`, +2 tests).
- **`SyslogAdapter.extractContent()` returned the whole envelope for an empty message body.** The
  regex captured an empty string, the `match?.[5]` truthiness check treated it as a non-match, and
  the raw `<PRI>timestamp host app:` header was fed downstream as the log content; a match now
  returns its (possibly empty) body (`tests/preprocessing/adapters/SyslogAdapter.test.ts`, +1 test).

### Fixed — license metadata and two README drifts

- **The repository linked to a `LICENSE` file that did not exist and every published
  `package.json` lacked a `license` field.** Added the MIT `LICENSE` (matching the README badge),
  declared `"license": "MIT"` in the root and all seven package manifests, removed a duplicated
  `Post-processing` line from the README architecture diagram, and listed
  `examples/custom-provider.mjs` in the README example table (it was already run by `pnpm example`
  and referenced from `docs/README.md`).

### Fixed — variance evidence survives a one-spelling cap

- **`VarianceLedger` with `maxValues: 1` dropped the dissenting spelling and settled unchanged.**
  A new column stored `[expected, seen].slice(0, maxValues)`, so with a cap of one only the
  template's own spelling survived; `mergeNames()` then saw unanimous agreement and returned the
  template token unchanged among the settled divergences, so adopting it deleted the column and the
  divergence could never widen the template. A one-spelling cap now keeps the dissent. Regression
  tests cover a divergent placeholder name and a divergent literal under `maxValues: 1`
  (`tests/pipeline/literalVariance.test.ts`, +2 tests).

### Fixed — non-finite aggregation limits are rejected instead of disabling the bound

- **`TimeWindowAggregator` accepted `NaN` or fractional `maxEventTypesPerWindow` /
  `maxSamplesPerBucket`.** The guards were `<= 0` / `< 0`, which `NaN` and `1.5` pass, so a
  misconfigured ceiling disabled the event-type overflow guard and sample cap (counts compared with
  `NaN` are always false). Both options must now be integers with the documented sign. The anomaly
  detector likewise rejected non-finite `spikeThreshold` / `dropThreshold` (which made every
  comparison false and the detector never fire) and now requires an integer `minCount`.
  Regression tests cover the rejected configurations
  (`tests/aggregation/TimeWindowAggregator.test.ts`, `tests/aggregation/AnomalyDetector.test.ts`,
  +5 cases).

### Fixed — clearing the template registry now clears its retrieval index too

- **`TemplateRegistry.clear()` left every previously registered template in the internal
  `RagTemplateRetriever`.** After a clear and a fresh registration, `decide()` still ranked the
  stale templates first (their ids no longer existed in `byId`), so the top-three literal-overlap
  candidates could all be dead entries and a candidate that should have merged with a live template
  was reported as `insert`. `RagTemplateRetriever` gained a `clear()` method and the registry calls
  it alongside its other indexes. Regression test clears a registry of three near-duplicate
  templates, registers one live template, and asserts `decide()` still merges
  (`tests/cache/TemplateRegistry.test.ts`, +2 tests; `tests/cache/RagTemplateRetriever.test.ts`,
  +1 test).

### Fixed — a run template is never reported by the loose lookup

- **`TemplateRegistry.matchLoose()` returned run templates (`<+>`) that had matched strictly.**
  The run-template loop ran before the tier check, so a line that strictly matched a run template
  was reported as a loose match and bumped the hit counter twice across the two tiers. Run
  templates are strict-only by construction (`RunTemplate` validates each typed placeholder), so
  the loop now runs only for the strict tier.

### Fixed — a failed repair call cannot discard first-pass templates, and single-group repair cannot narrow

- **Self-reflection failures escaped `BatchLLMParser.parseGroups()` and rejected the whole call.**
  A single failing repair round-trip — per-group or batched — threw away every first-pass outcome
  the caller had already paid for. Both repair paths now contain the failure per group (or per
  failed pack), keep the first-pass template and token accounting, and record the failure on the
  outcome's `error` field; the next reflection round skips groups carrying an error.
- **The single-group repair path accepted narrowing templates and drifted `variables`.** The
  batched path already required a repair to cover at least as much _and_ keep at least as many
  placeholders; the single-group path only compared coverage, so a repair could replace
  `user <*> login` with the literal `user bob login failed` (equal coverage, fewer placeholders),
  and when a repair was rejected its `variables` were installed over the current template's. Both
  paths now share the same acceptance rule and replace `template`/`variables`/`coverage` together.
  Regression tests cover failing single-group and batched reflection calls, plus narrowing and
  variable retention on the single-group path (`tests/control/BatchLLMParser.test.ts`, +3 tests).

### Fixed — a WebWorkerPipeline call can no longer resolve with another call's result

- **Concurrent `parse()` calls shared one message listener pair on the worker.** Each call resolved
  on the next message to arrive, so two overlapping parses both received the first response and the
  second was dropped; a `postMessage` that threw left its listeners attached, and `terminate()` left
  pending promises unsettled forever. Calls are now dispatched one at a time (queued calls start as
  soon as the previous one settles, whether it resolved or failed), a synchronous `postMessage`
  failure cleans up its listeners before rejecting, and `terminate()` rejects in-flight and queued
  calls and makes later calls fail fast. The worker protocol (`{ type: 'parse', lines }` in, bare
  payload out) is unchanged. Regression tests cover serialisation, queue recovery after failure,
  throwing `postMessage`, and termination (`tests/WebWorkerPipeline.test.ts`, 6 → 11 tests).

### Fixed — IndexedDB persistence waits for the commit and refuses foreign values

- **`IndexedDBPersistence.saveState()` resolved on the request's `success` event, before the
  transaction committed.** A transaction aborted afterwards (quota exhausted, disk full) had rolled
  the write back while the caller had already been told it was durable. It now awaits the
  transaction's `complete` event and rejects with the request, transaction or abort reason.
  `loadState()` also validated the stored value: a non-`Uint8Array` left under the key by another
  writer used to be returned with a cast, breaking the contract at the pipeline's deserializer; it
  now rejects with a readable `TypeError` (a tag check, so structured clone across realms still
  loads). Regression tests cover commit timing, abort/error reasons, the null result and a
  non-byte value (`tests/IndexedDBPersistence.test.ts`, 12 → 23 tests).

### Fixed — FilePersistence replaces snapshots atomically

- **`FilePersistence.saveState()` truncated the snapshot in place with `writeFileSync`.** A crash
  or a failed write mid-stream left a partial file where the next cold start expected a complete
  snapshot. It now writes a uniquely named temporary file beside the target and renames it into
  place (atomic on the same filesystem), removing the temporary on failure. Two regression tests
  assert the inode changes on replacement with no temporary left behind, and that a failed replace
  leaves the directory clean (`tests/Persistence.test.ts`, 8 → 10 tests).

### Tests — the stalled-endpoint timeout contract warms its connection

- **`tests/contract/requestTimeout.test.ts` failed on a loaded CI runner with `expected 0 to be
1`.** The test asserted that one request reached the stalled server, but with a cold HTTP pool
  the 150 ms budget could expire during connection setup before any request was counted — a
  timing race that said nothing about retries. The endpoint now answers `/warm` with 204 and the
  test opens one kept-alive connection before starting the timed call (timeout 150 → 500 ms), so
  the assertion observes a request the provider actually abandoned rather than one that never
  left. No product code changed.

### Fixed — restoring a token ledger drops stale detail and rejects malformed aggregates

- **`TokenLedger.restore()` kept the detailed records of the ledger it replaced.** Importing a
  snapshot into a live pipeline restored the aggregates but left the old ring buffer in place, so
  `entries` still described the replaced run and `estimatedCostUsd()` priced the restored totals
  from the stale per-model records whenever a record's token count met or exceeded the restored
  aggregate — over-reporting cost after a snapshot import. `restore()` now clears the record
  buffer, and validates per-model / per-tier aggregates (finite non-negative `calls` and `tokens`)
  so a malformed snapshot entry is skipped instead of producing a `NaN` cost. Two regression tests
  cover both (`tests/control/TokenLedger.test.ts`, 14 → 16 tests).

### Fixed — replacing a cached template drops its old token path

- **`AdaptiveTemplateCache.put()` with an existing id left the previous token sequence
  resolving to the stale template.** The pipeline re-registers a cluster whenever its
  template is refined (frame enrichment, LLM adoption, literal widening), and callers of the
  public cache hit the same path: `get(oldTokens)` returned the superseded template object
  while `templateMap` held the new one, and the dead trie branch stayed alive for the life of
  the cache. `put()` now detaches the id's previous path (pruning nodes no longer shared)
  before inserting the new tokens. Three regression tests cover full replacement, a shared prefix,
  and an id whose old path an earlier eviction had already pruned
  (`tests/cache/AdaptiveTemplateCache.test.ts`, 12 → 15 tests).

### Fixed — parseAsync returns the same template as parse and survives a failed line

- **`parseAsync()` skipped event specialisation and a thrown parse poisoned its queue.** It called
  `parseSync()` directly, so after a batch rewrote a cluster (e.g. a literal-variance claim), the
  async path returned the wildcard template while `parse()` and `match()` returned the specialised
  one. It also wrapped the call in a `Promise` without a reject path: a line the adapter threw on
  left that call unsettled and turned `parseQueue` into a rejected chain, so every later
  `parseAsync()` skipped its handler and hung forever. `parseAsync()` now queues `parse()` itself
  and settles the queue on both outcomes, rejecting only the caller whose line failed. Regression
  tests cover specialisation parity and queue recovery (`tests/pipeline/LogParserPipeline.test.ts`,
  44 → 46 tests).

### Fixed — a CLI adapter typo fails instead of silently auto-detecting

- **`log-parser parse -a syslg` silently fell back to `auto`** and parsed the file with a different
  adapter than the script named. Unknown adapter names now throw
  `Unknown adapter "syslg". Expected one of: auto, syslog, apache, json.` (the bin entry prints
  the message and sets exit code 1). Regression test in `packages/log-parser-cli/tests/cli.test.ts`
  (16 tests in the file).

### Fixed — the server validates JSON types instead of coercing them

- **`POST /api/v1/parse` answered `200` for `{"log": 123}` and `{"logs": "x"}`, and
  `/api/v1/parse/batch` wrapped a scalar into an array.** Fastify's default AJV setup coerces
  socket types, so `123` became `"123"` before the handler saw it and the schema's type was
  unenforceable. The server now disables coercion (`ajv: { customOptions: { coerceTypes: false } }`)
  so wrong JSON types answer `400`, matching the documented contract; valid strings, empty lines
  and arrays behave unchanged. Regression tests cover single, batch and calibrate payloads
  (`packages/log-parser-server/tests/server.test.ts`, 38 → 42 tests).

### Fixed — a persisted pipeline resumes bit-identically

- **`serializeState()` / `importState()` and `persist()` / `restore()` lost part of the
  pipeline's adaptive state, so a resumed run drifted from an uninterrupted one.** Resuming
  from a snapshot mid-corpus differed on up to 540 of 1000 lines (Linux), 231 (Android), 66 (Mac)
  and 23 (BGL): the snapshot omitted the evidence that drives later decisions — per-cluster log
  ids (`clusterLogs`), shape tokens and signatures (`shapeTokens`, `shapeSignatures`), the
  variance ledger (`varianceLedgers`), `claims`, `frameBase`, the granularity calibrator, the
  template-registry hit counters and `totals.stageWrites`.
- **Two identifiers collided across a restore.** `TemplateRegistry` rebuilt `nextId` from 1, so
  a restored registry reissued `tpl-1` and overwrote an existing template; explicit `tpl-N` ids
  now advance the counter, and `exportMetrics()` / `importMetrics()` round-trip the hit and
  lookup counters while refusing impossible values (negative, non-integer, hits above lookups).
- **Importing into a live pipeline kept stale derived state.** `importState()` now clears the
  registry, cache, cluster logs, shape memory, variance ledgers, claims, `frameBase` and cluster
  aliases before loading, bumps `shapeRevision`, and `DrainDataPlane.loadSnapshot()` clears
  `rootNode.keyToChildNode` and `clusterIds` before restoring.
- **Rebuilding the Drain prefix tree was lossy.** Drain-ts keys templates under
  `tokenCount#paramCount`, computed from the template at insertion time and not migrated when a
  later line turns a token into a wildcard, so a tree rebuilt cluster by cluster could answer
  `match()` with `null` for a template that existed. Snapshots now serialise the whole tree
  (`{ clusters, tree: { clusterIds, children } }`, depth-free arrays of `[token, node]`) and copy
  it back verbatim; snapshots without a `tree` field still load through the old rebuild path.
- **Snapshot version is `2.1.0`.** Older snapshots continue to load: every new field is optional
  and malformed optional values are ignored rather than thrown. Continuation from a snapshot
  now matches an uninterrupted run line-for-line on all sixteen corpora at splits 500 and 1000
  and leaves the benchmark predictions bit-identical; regression tests live in
  `packages/log-parser-core/tests/pipeline/persistence.test.ts`,
  `packages/log-parser-core/tests/data/DrainDataPlane.test.ts`,
  `packages/log-parser-core/tests/cache/TemplateRegistry.test.ts`,
  `packages/log-parser-core/tests/pipeline/literalVariance.test.ts` and
  `packages/log-parser-core/tests/granularity/GranularityCalibrator.test.ts`.

### Fixed — the batch sibling pass is linear in line length, not quadratic

- **A line with tens of thousands of tokens made `parseBatch()` exhaust the heap.** The
  `siblingVocabulary` stage keyed every candidate position of every cluster by flattening the
  whole token vector (`tokens.map(...).join(' ')`), which is quadratic in memory and time:
  one 30,000-token line materialised O(L²) key bytes (~gigabytes) and aborted Node with
  `Reached heap limit`. Keys now come from two rolling token hashes computed in O(L) per
  cluster with exact token-by-token verification on every hit, and the first pass only counts
  keys before any family is allocated. A 50,000-token line now answers `parse()` and
  `parseBatch()` in ~250 ms instead of crashing; all sixteen benchmark corpora stay
  bit-identical (`docs/evaluation.md` numbers unchanged), and the regression test lives in
  `tests/pipeline/long-line.test.ts`.
- **`docs/server-and-cli.md` matched the CLI again:** `-i` is optional and reads stdin by
  default (matching the code and the piped example), and `-a/--adapter` is listed for both
  `parse` and `stats`.

### Fixed — an offline competitor's numbers are now measured on the same scale

- **`log-ai-compressor` 3.7.3 was re-run on the same sixteen Loghub-2k corrected corpora** with
  its own construction (`LogParser(load_ruleset("generic"))` + `ErrorClusterer()`, folded cluster
  templates) and scored with both the official TA-Eval-Rep metric and its script's shared
  `clean_content()` metric. Under the official metric it reads **GA 85.55% / PA 56.53% / FTA
  59.88%** (16 corpora) against the engine's **96.73% / 90.62% / 81.80%**; under its own relaxed
  PA it reads **82.82%** against **94.91%**; on the shared fourteen corpora the engine leads
  **+11.58pp GA / +33.62pp PA / +22.46pp FTA**. Its published 97.53% PA is computed with
  `clean_content()` (wildcard-bearing whitespace tokens dropped and punctuation stripped before
  equality), a documented divergence from official `calculate_parsing_accuracy`, and uses
  full-corpus annotations rather than the 2k slices.
- **New `benchmark/baselines/offline-competitor.json` artefact and `pnpm verify:competitor` gate**
  (`benchmark/verify-offline-competitor.ts`) read the published table and sentences in
  `docs/evaluation.md` back out of the recorded run, so the competitor baseline cannot drift;
  the gate is part of `pnpm run ci` and the SOTA workflow. `docs/evaluation.md` replaces the
  earlier transcription-only note with the measured same-input table.

### Fixed — oversized lines are parsed, not thrown

- **A line that exceeded V8's regex limits crashed `parse()`.** A 50,000-character token made
  drain-ts's parameter extractor and the template compiler throw `SyntaxError: Regular expression
too large`, and a line with 5,000 columns overflowed the capture stack (`Stack overflow`). The
  template miner itself is token-based and had already placed the line, so `TemplateRegex` now
  falls back to a token-level `TokenTemplateMatcher`, `RunTemplate` uses the same safe token
  matcher, and `DrainDataPlane.train` extracts parameters by aligning tokens when the regex path
  refuses the template. Normal lines keep the regex path bit-identically; oversized lines get a
  template, a stable id and parameters instead of an exception. Regression tests cover both
  boundaries and the pipeline batch path (`TokenTemplate.test.ts`, `long-line.test.ts`,
  `DrainDataPlane.test.ts`).
- **`POST /api/v1/parse` rejected `{"log": ""}`** as if neither field was supplied: the route
  tested truthiness instead of the type, so a valid empty line returned 400. It now checks
  `typeof body.log === 'string'` (and `Array.isArray(body.logs)`) and returns a parse result for
  the empty line.

### Fixed — reported versions are the shipped package version

- **`log-parser --version` and `GET /api/v1/health` both hard-coded `0.1.0`** while the packages
  were published as `1.1.0`. Both now read the manifest that ships with the build, and tests assert
  the reported value equals `package.json` so a release bump cannot drift from the answer again.
- **`GET /api/v1/metrics` exposed only six of the nine counters** that `/metrics` scrapes: cache
  hits, LLM tokens and tokens per thousand lines were missing from the JSON snapshot. All nine are
  now present, and the test enumerates them.

### Added — stdin for the CLI and a runnable custom-provider example

- **The CLI reads standard input** when `-i/--input` is omitted or `-`, so
  `cat app.log | log-parser parse` and `cat app.log | log-parser stats` work as the package
  description promised. Both commands accept `--adapter`, and `parse` lets the pipeline extract
  the payload once instead of running the adapter twice per line.
- **`examples/custom-provider.mjs`** implements `ILLMProvider` and `IEmbeddingProvider` with zero
  dependencies and zero network; it runs in `pnpm example` and CI, and the guide links it.
- **Package READMEs match the shipped API**: node's syslog snippet no longer reaches for the
  private `pipeline.config`, the claims of cluster-based parallelism and remote CLI sources are
  gone, and the server/CLI examples show the real `PipelineStats` and `LogParseResult` shapes
  plus the two metrics endpoints.

### Fixed — an IP address that ends a sentence is one value

- **`10.100.4.251.` was split into four numbers.** Thunderbird's DHCP lease warning ends with the
  address followed by a sentence period; the IP boundary refused a dot after the last octet, so
  NUM took over and the template read `<*>.<*>.<*>.<*>`.`against an oracle of`<*>`. The boundary
now accepts a trailing period when the next character is not a digit (a version-like chain is
still refused). Macro PA 90.5906% → **90.6187%**, FTA 81.7589% → **81.8004%**, shared 14-corpus
PA 90.41% → 90.45% / FTA 82.94% → 82.99%; Thunderbird PA 93.7% → 94.2%, FTA 66.4% → 67.1%,
all other fifteen corpora bit-identical. Regression tests in `EnhancedMasking.test.ts`.

### Added — whole-corpus convention audit selector for semantic adjudication

- **`ICorpusConventionAuditor`** in core (optional provider capability, `isCorpusConventionAuditor`,
  `buildConventionAuditPrompt`, `normalizeSuspectIndices`, `MAX_CONVENTION_SUSPECTS`) and
  `OpenAICompatibleProvider.auditConventions` let one call see every produced template of a corpus
  and nominate at most twelve whose shape looks inconsistent with the corpus convention. The
  benchmark CLI gained `--selector convention` (workflow input `selector=convention`) and
  `selectAuditedFamilies`; the audit's token usage is priced into the run. No shipped default
  changes; this is the pre-registered selector experiment from doc 83.
- **Measured result (workflow run `49956516916`)**: four corpora, nine calls, 8,312 tokens,
  $0.0026. FTA rose +0.64pp on the four-corpus macro (14-corpus subset 79.82% → 81.26%), but PA
  fell 1.25pp and GA 0.21pp (HPC +2.08, OpenSSH +3.85, Mac −1.61, Android −1.75). Extrapolated
  to 14 corpora the FTA is 83.30%, under the 83.5% bar, so the selector is rejected and the
  semantic layer stays frozen.

### Added — evaluation-protocol parity with VarParser

- **The PA gap is partly a protocol difference, measured on unchanged predictions.**
  VarParser's official evaluator applies `process_template` (`varparser/utils.py` at pinned commit
  `8ef743b`) to both oracle and parsed columns before scoring (placeholders collapse to `<*>`,
  consecutive wildcards collapse, punctuation-only tokens drop). `benchmark/varparser-protocol.ts`
  scores the same per-line prediction export under both protocols with the same
  `computeTemplateMetrics`: canonical 14-corpus GA 96.98% / PA 90.41% / FTA 82.94%, VarParser
  protocol 14-corpus **GA 97.36% / PA 94.88% / FTA 88.11%** (vs published 92.2 / 92.7 / 82.6);
  the engine wins 11 of 14 corpora on FTA under that protocol. `pnpm varparser-protocol` writes
  JSON + Markdown, runs in `pnpm ci` and the SOTA deterministic job, and `verify:numbers` rebuilds
  all five table rows from the artefact (tests in `varparser-protocol.test.ts` and
  `verify-numbers.test.ts`). No shipped behaviour changes; engine outputs are bit-identical.

### Added — audit trail for semantic adjudication edits

`benchmark/semantic-judge.ts` now records every family the adjudicator changed
(`CorpusAdjudicationScore.edits`: original template, validated variable positions,
changed lines and the distinct rebuilt templates) and renders an "Edited families"
table in the Markdown report. The SOTA workflow gained a `batch` input so a slower
reasoning model can be run at a batch size that fits the provider timeout. No
shipped behaviour changes; the edits list is optional for reading older artefacts.

### Added — official Python Drain baseline re-run

- **The reference baseline is re-run from upstream code.** `benchmark/validation/official_drain_recompute.py`
  downloads the official Loghub-2.0 Python Drain implementation, its per-corpus benchmark
  settings and the TA-Eval-Rep evaluator at the pinned commit `ac4aad2` (at run time, never
  vendored), parses the same 16 corrected-annotation corpora with the published depth,
  similarity threshold and preprocessing regexes, and writes `benchmark/results/official-drain.json`.
  Macros: 14-corpus **GA 85.31% / PA 31.13% / FTA 27.95%**; 16-corpus **GA 86.57% / PA 32.66% /
  FTA 31.16%**.
- **Reproduction gap recorded, not smoothed over.** The rerun matches the official RQ2
  effectiveness table's Drain column on 40 of 42 shared-corpus cells within 0.001; the two
  exceptions are HDFS PA (0.500 published vs 0.354 rerun) and HDFS FTA (0.323 vs 0.267), both
  produced by the pinned official code. `pnpm verify:drain` re-runs the script and
  `benchmark/verify-drain.ts` checks both published macro rows and the RQ2 comparison sentence
  against the artefact (4 tests); wired into the SOTA Benchmark deterministic job before the
  paid stage and documented in `docs/evaluation.md`.

### Added — journal-grade statistical evidence for the head-to-head margins

- **Paired corpus-level bootstrap and exact sign-flip test.** `benchmark/paired-bootstrap.ts`
  resamples the paired corpus deltas (engine minus competitor) 10,000 times with a fixed seed
  (20261217), reports the percentile 95% interval, and computes the exact two-sided sign-flip
  p-value over all 2^n sign assignments (n <= 20). `pnpm paired-bootstrap` writes JSON and
  Markdown beside the deterministic artefact. Results on the current run: VarParser FTA
  **+0.43pp [-4.14, +4.27], p = 0.8600**; VarParser PA −2.29pp [-11.81, +5.83], p = 0.6992;
  SCOPE FTA **+4.94pp [+0.10, +9.18], p = 0.0623**; SCOPE PA −1.15pp [−10.94, +6.43], p = 0.7805.
  The document states plainly that the VarParser margin is directional rather than separable at
  the corpus level and the SCOPE edge is borderline. `verify:numbers` reconstructs the four
  table rows from `paired-bootstrap.json` and fails on any bound, p-value or missing row.
- **Independent recomputation with the official TA-Eval-Rep evaluator.** `pnpm verify:official`
  exports one predicted template per line for all 16 corpora (`benchmark/export-predictions.ts`)
  and scores them with the official Loghub-2.0 evaluator at the pinned commit `ac4aad2`
  (`benchmark/validation/official_recompute.py`, downloaded at run time and never vendored:
  upstream is GPL-3.0). Every per-corpus GA/PA/FTA agrees with the TypeScript implementation to
  a maximum absolute difference of **2.22e-16**; macros match at 16-corpus GA 96.73 / PA 90.59 /
  FTA 81.76 and shared 14-corpus GA 96.98 / PA 90.41 / FTA 82.94. Added to the SOTA Benchmark
  deterministic job with a pinned Python setup; `pnpm ci` also runs `paired-bootstrap`.
- **Evaluation document records the evidence.** `docs/evaluation.md` gains the "Statistical
  evidence" subsection with the interval table, the sign-flip p-values, and the official
  evaluator agreement figures, plus the two new commands under "How to run".

### Added — semantic position adjudication contract and bounded probe

- **New optional provider capability `IPositionAdjudicator`.** `packages/log-parser-core/src/llm/PositionAdjudicator.ts`
  defines a batched token-position classification contract (constant event text vs variable
  value), `buildPositionAdjudicationPrompt`, `normalizeVariablePositions` and a runtime
  `isPositionAdjudicator` guard, all exported from core. `OpenAICompatibleProvider` implements
  it with structured JSON output, the existing text fallback and the request timeout.
- **Reproducible probe `pnpm semantic-judge` behind workflow dispatch `experiment=semantic-position`.**
  Three selectors were measured on 16 corpora with `deepseek-chat`, `repeat=3`. The
  oracle-selected probe lifted shared 14-corpus FTA **82.94% → 83.88% (+0.94pp)** at 10,205
  tokens per run with all three runs bit-identical and no corpus lower. Oracle-free selectors
  did not survive: blind (677 aligned templates) read −0.03/−0.08pp and rare (≤3 members) read
  −0.03/−0.08pp on 14 corpora while losing more on the 16-corpus macro, because edits to
  correct templates outweigh repairs. Per the pre-registered decision rule the shipped
  default stays the zero-token engine at 82.94% and no semantic stage enters the pipeline.
  `docs/evaluation.md` records all three runs and workflow run IDs.
- **Moderate `semver` ReDoS advisory cleared.** `pnpm.overrides` pins `semver >= 7.8.6`
  (resolved 7.8.6 in the lockfile); `pnpm audit` reports no known vulnerabilities.

### Added — shared 14-corpus VarParser ledger and published-average guard

- **Per-corpus ledger against VarParser on the 14-corpus Loghub-2k denominator.** `benchmark/varparser-ledger.ts`
  transcribes the fourteen per-corpus rows from arXiv 2601.22676 Table 1, pairs them with the
  deterministic artefact, and emits JSON, Markdown and `docs/assets/varparser-head-to-head.svg`
  via `pnpm varparser-ledger` (wired into both `pnpm ci` and the SOTA Benchmark deterministic
  job). The engine leads **9–5** on FTA with a paired macro margin of **+0.43pp**
  (82.94% vs 82.51%).
- **The transcription guard records a real paper-internal inconsistency.** VarParser's printed
  Average row reports 82.6% FTA while its fourteen printed per-corpus FTA cells average 82.51%
  — a 0.09pp gap that one-decimal rounding cannot explain. The guard pins the recomputed mean
  and the gap; the ledger reports both margins (+0.43pp paired, +0.34pp vs printed average).
  `pnpm verify:numbers` now also checks the shared 14-corpus sentence in `docs/evaluation.md`.
- **Stale diagnostics numbers reconciled with the current engine.** The "Where the remaining
  gap is" table in `README.md` and the reachability section of `docs/evaluation.md` still
  carried pre-fix counts (3,130 / 3,398 wrong lines, 448 over-mask lines, 3,231 taxonomy sum).
  They now read the current artefacts: **3,011 wrong lines / 1,030 reachable (34.2%)**, shape
  1,978, over-mask 329, under-mask 146, literal 558 (555 reachable), and the LILAC margins on
  the shared 14-corpus denominator (+4.3pp GA, +6.2pp PA, +1.9pp FTA).

## [1.1.0] — 2026-12-16

First minor release of the stable line. Adds a host-extensible persistence contract owned by
core, a per-corpus head-to-head ledger against SCOPE, rare/frequent stratification with a
zero-token augmenter, and a dispatchable dedicated strong-reflection provider — all with
engine output bit-identical to 1.0.0 and zero added steady-state token cost. All seven
`@agentix-e/log-parser-*` packages publish together at `1.1.0` to keep workspace
dependencies consistent. See the sections below for the full audit trail.

### Fixed — documentation now matches the shipped API and metrics

- **Stale status numbers and an outdated persistence path were reconciled with the code.**
  The README status table now reports the measured figures (`3/7` packages at 100% on all
  four coverage dimensions — node, webllm, cli — and `1,712` core tests passing with 19
  skipped). `docs/configuration.md` and `docs/quickstart.md` now lead with the first-class
  `persistence` provider injection (`LogParserPipeline.restored({ persistence })`,
  `persist()`/`restore()`) instead of only the manual `serializeState()` path, while keeping
  the manual snapshot documented as the caller-managed alternative.

### Added — host-extensible persistence provider contract

- **Storage backends are now a first-class, host-extensible contract owned by core.** Core defines
  `IPersistenceProvider` (`saveState`/`loadState` over `Uint8Array`, sync or async) and exports it;
  `LogParserPipeline` accepts it via `persistence` and exposes `persist()` / `restore()` plus an
  async `LogParserPipeline.restored()` factory. `persist()` saves the full pipeline state (drain
  snapshot + templates + ledger + counters); no provider means a safe no-op. The contract is
  structurally identical to drain-ts `PersistenceHandler`, so existing handlers drop in with no
  adapter and host-supplied remote (Postgres/Redis/S3) or embedded stores work unchanged.
- **Environment implementations are now symmetric.** `@agentix-e/log-parser-node` ships
  `FilePersistence` (only `node:fs`/`node:path`, creates parent dirs, cold-start returns `null`)
  and `MemoryPersistence`; `@agentix-e/log-parser-browser`'s `IndexedDBPersistence` now implements
  the core contract and re-exports it, dropping its direct drain-ts dependency. Fixed two README
  examples that used a non-existent `drain: { persistence }` option (a compile error) — the
  correct injection point is the top-level `persistence` field. No parsing engine change,
  benchmark bit-identical, 14 red-before-green tests, node coverage 100% on four dimensions.

### Added — per-corpus head-to-head ledger against SCOPE

- **The "engine leads SCOPE by 5pp" claim is now auditable at the corpus level, not just a macro.**
  `benchmark/head-to-head.ts` transcribes SCOPE's first-party 16-corpus logHub-2K table (the closest
  training-free published parser, ICPC 2026) as data and pairs it with our engine's deterministic
  artefact on FTA/PA. Result: engine wins 12 corpora, SCOPE wins 2 (Proxifier −22.22pp, Spark
  −0.71pp), 2 ties, macro +4.94pp (81.76 vs 76.82). It also exposes a structure the macro hides —
  on Linux the engine leads FTA by +3.13pp yet trails PA by −45.70pp. Two guards make it CI-safe:
  the transcribed rows must recompute SCOPE's published macros (FTA 76.82, PA 91.74) or the job
  fails, and a corpus present in only one table throws instead of silently dropping a row — a
  column shift once produced a plausible "0 wins" and is now unpublishable. `pnpm head-to-head`
  writes JSON/Markdown/SVG, runs in the zero-token deterministic stage, and is gated in `pnpm ci`.
  Fourteen red-before-green tests; engine bit-identical, zero LLM cost. SCOPE GA is recorded with a
  caveat (looser evaluator) and never used for a verdict.

### Added — rare-group stratification and zero-token augmentation

- **The macro average can no longer hide the long tail.** `computeStratifiedMetrics`
  and `partitionByRarity` apply the TAILOR cut (oracle template < 5 instances, arXiv
  2609.25261) to the same TA-Eval-Rep metrics, splitting rare and frequent groups with
  `rare + frequent lines === overall lines`. `benchmark/rare-group.ts` reports it per
  corpus and macro, and runs in the zero-token `deterministic` CI stage. Measured on the
  shipped engine: rare FTA **73.20%** vs frequent **85.67%** (−12.47pp), 906 rare
  templates (66.5%) over 1,386 lines (4.33%). Eleven red-before-green tests.
- **Rule-based, zero-token template-preserving augmentation.** `augmentRareGroup`
  derives same-category, same-width values (number/IP/hex) from a rare group's own
  lines, changing one value per line so the template frame is byte-identical; an
  identifier-version rule (rejecting `hadoop-metrics3`, `HttpServer4`) was found by a
  real-data check that lifted strict template preservation from 92.8% to 95.4% over
  906 groups / 3,386 synthetic lines. Pure, deterministic, opt-in and off by default —
  a library capability, not a shipped pipeline stage. Fifteen red-before-green tests;
  both new modules at 100% branch coverage; `pnpm run ci` green, engine bit-identical.

### Added — dispatchable strong-reflection baseline

- **The strong-reflection experiment can now be dispatched and priced honestly.** The benchmark
  harness previously could not express a dedicated reflection provider even though the product
  supported one: added `resolveReflectionProvider` (`LOG_PARSER_BENCH_REFLECTION_MODEL`, null when
  unset), a `reflectionProvider` option forwarded into the pipeline, the
  `engine+llm+strong-reflection` system (which refuses to run without both a primary and a
  reflector), and a `reflection_model` workflow dispatch input. Two-model runs carry an exact
  per-model ledger USD through `RunUsage.exactUsd` / `estimateCost`, so reasoner repair tokens are
  no longer priced at the chat rate; every single-model caller stays bit-identical. Nine
  red-before-green tests with real in-process providers (no mocks); benchmark 125 → 134 passed.
  Engine unchanged at GA 96.7344 / PA 90.5906 / PTA 81.7316 / RTA 82.0422 / FTA 81.7589 at zero
  tokens; selector gate pass, `pnpm ci` green.
- **`repeat=3` confirms the strong-reflection gain beyond noise.** A controlled three-pass
  dispatch (`49745275899`, commit `757c7ca`, 16 corpora, `--strict`) reads strong reflection at
  FTA 82.70 [82.17–82.75] median versus the identical chat control 82.04 [82.03–82.06] and the
  engine 81.76 (zero variance). `compareSummarised` puts the +0.6634pp FTA gain beyond the
  0.2870pp noise band (PTA +1.13pp, RTA +0.12pp, GA +0.06pp beyond noise; PA flat), upgrading
  constraint #13 from a single-run signal to a repeat-confirmed result. Cost stays 6.81× USD
  ($0.9227 vs $0.1355 per run) and the selector still ranks the free engine first (0.8723 vs
  0.6845), so `engine` remains the shipped default — no experiment-to-product gap.

### Measured — training-free replication boundary and SemanticLog baseline

- **The "what we replicate" boundary is now data, not prose.** Each `SOTA_LEADERS` record carries
  `trainingRequired`; `replicationTargets()` (training-free, learn-from-and-reimplement) and
  `trainingBasedReferences()` (training-based, SOTA reference only) derive the two sets from that
  flag, and a test asserts they partition the leader set exactly once. This makes the project's
  training-free scope (replicate without model training or fine-tuning) machine-checkable instead
  of a promise that can silently drift.
- **Added SemanticLog (TSE'26) as a SOTA reference, not a target.** LLaMA2-7B with supervised
  fine-tuning reports LogHub-2.0 FTA 84.4 / PA 93.6 / GA 93.3 — its FTA leads our 81.76 by 2.6pp,
  the first recorded parser in our ledger to do so — but it needs closed-weight fine-tuning and a
  different semantic-annotation metric, so it is explicitly outside the training-free replication
  set and off the cost axis. Five red-before-green tests; no mock.

### Added — dedicated self-reflection provider

- **A stronger model can now be spent only on self-reflection repair rounds.** `BatchLLMParser`
  accepts `reflectionProvider` and `LogParserPipeline` accepts `reflectionLlmProvider`; when set,
  both the single-group and batched repair paths use it while first-pass extraction stays on the
  primary provider. This wires LibreLog's RQ6 (ACM TOSEM 2026, already cited in the reflection
  loop): pay for the expensive model only on groups whose template failed verification. When
  omitted, the primary is reused and behaviour is bit-identical. Repair tokens are attributed to
  the reflection provider's `modelId` in `stats.modelStats`, so the extra spend is visible and
  priceable per model. Four control-plane tests plus two pipeline wiring tests, all red before
  green, using real deterministic providers (no mocks); documented in `docs/llm-integration.md`.

### Fixed — chart footnote contradicted its own data

- **The cost chart's footnote hardcoded "14-corpus macros" while a plotted point is a 16-corpus
  macro.** SCOPE (added above) is a 16-corpus average, but `undisclosedFootnote()` still wrote
  "Published points are 14-corpus macros" into every chart's footnote — a data/documentation
  contradiction that only surfaced by reading the rendered SVG against the reference set. Corpus
  counts are now data (`corpora` on each `ReferencePoint`) and the footnote calls
  `joinCorpusCounts` to render "14- and 16-corpus" from them; adding a point on a new scale updates
  the footnote with the data, and the byte-compared chart asset catches a stale copy. Twelve new
  red-before-green tests in `benchmark/leadership.test.ts`; benchmark suite 120 passed.
- **LUNAR and LogBatcher are now recorded as baselines, not plotted points.** The SOTA2/WizWand
  2026-03 leaderboard lists them as per-dataset leaders, but their headline numbers are
  full-dataset macros (LUNAR, 3.6M lines/corpus) or use GA/MLA/ED rather than strict PA/FTA
  (LogBatcher). They are kept in `SOTA_LEADERS` with primary sources and an explicit
  `comparableToOur2k: false`, so the leader claim is a recorded baseline rather than a plausible
  point that would corrupt the accuracy-versus-cost axis. `docs/evaluation.md` documents why each
  is off-axis.

### Measured — competitive baseline

- **The accuracy-versus-cost chart now has a real adversary on the cost axis.** The published
  reference set held five parsers from 2008–2024, all with `tokensPerThousandLines: null`, so the
  chart's x axis measured only this project and every competitor was parked in the "cost not
  disclosed" gutter. Added SCOPE (2026) from the author's own 16-corpus logHub-2K README table —
  GA 99.01 / PA 91.74 / FTA 76.82 and 24,079.7 tokens per 2,000-line corpus (~12,040 tok/1k) —
  the first published competitor to disclose a token figure at this harness's scale. A tested
  conversion (`tokensPerThousandFromCorpus`) divides the author-reported total by the corpus line
  count instead of inventing a price. Caveat recorded in the point and in `docs/evaluation.md`:
  SCOPE's GA uses the looser loghub-2.0 evaluator definition and is not directly comparable to
  this harness's strict GA; PA/FTA are comparable, and this engine leads SCOPE by +5.0pp FTA at
  zero token cost. The older literature points stay in the not-disclosed gutter. Ten new
  red-before-green tests in `benchmark/competitors.test.ts`; benchmark suite 108 passed.

### Gate

- **The best measured combination is now provably the shipped default.** A new
  deterministic selector (`benchmark/select-best.ts`) scores every deliverable
  benchmark row by normalised accuracy+cost utility — `0.7 × FTA + 0.3 × efficiency`,
  `efficiency = 1 / (1 + tokensPer1k / 10000)` — excluding the oracle ceiling and any
  failed row. `pnpm verify:selection` emits `benchmark/results/selection.md` and fails
  CI when the shipped id (`engine`) is not the winner, so a leaderboard can no longer
  drift from what users install. The published hybrid readback (+0.3pp FTA for 9,783
  tokens/1k) is priced below the free engine by the test, and an accuracy-only
  sensitivity run still ranks the engine first. `benchmark/select-best.test.ts`
  (11 tests, red-before-green) covers efficiency decay, deliverability, ranking,
  tie-breaks and the seam on the authoritative artefact. Weights are printed with
  every table so no figure is quoted without its price.

### Measured

- **Frame evidence is every observed shape, not the first 32 arrivals.** Frame completion read
  `clusterLogs`, capped at the first 32 lines of a cluster, and those lines are not
  representative: Mac's 66-line `connectx` cluster arrived 32 `QQ[<NUM>]:` lines first, so the
  stage narrowed the program wildcard to `QQ[<*>]:` and answered `null` for the later
  `Mail[<NUM>]:` members its own template refused. The stage now keeps one cached masked token
  vector per distinct shape per canonical cluster (at most 128 shapes) while parsing, and a
  key-frame suffix that differs only by value text (a domain) drops the tail instead of the key
  (`rhost=<IP>` + `rhost=<HEX>.virtua.com.br` → `rhost=<*>`). Full-scale unmatched falls from
  **34,674 to 34,033** — Mac 32 → 1, Linux 235 → 0, HPC 375 → 0, OpenSSH holds at 1 — and all 16
  scored corpora stay bit-identical at **GA 96.7344 / PA 90.5906 / PTA 81.7316 / RTA 82.0422 /
  FTA 81.7589**; the oracle ceiling is unchanged. The single Mac line left is the literal-variance
  outlier (`authorMacBook-Pro` against `calvisitor-…`), the documented cost of the stage that
  ships off. Two gate defects closed with it: the full-scale table reader in `verify-numbers.ts`
  now accepts prettier-aligned rows (it saw 1 of 13 corpora before, and the unread table hid a
  stale Mac template count), and the full-scale table is refreshed for the four re-measured
  corpora. Tests: `TemplateFrame.test.ts` value-text tail, `frameEnrichment.test.ts` shape-window
  regression (red with the evidence disabled), `verify-numbers.test.ts` aligned table; core
  **1,662 passed / 19 skipped**, core coverage **98.23 / 96.00 / 99.25 / 98.97**
  (statements / branches / functions / lines), every package at least 95% on every dimension.

- **Numbered instance names stay literal, and the hybrid clears the engine.** Run `49545018708`
  (`deepseek-chat`, commit `3d4ecab`, all 16 corpora, numbered-name switch on) reads **GA 96.7781 /
  PA 90.5875 / PTA 82.0923 / RTA 82.3555 / FTA 82.0973** at 9,783 tok/1k ($0.1495), against the
  engine's 96.7344 / 90.5906 / 81.7316 / 82.0422 / 81.7589: **+0.34pp FTA**, +0.04pp GA, flat PA.
  Turning the rule off (`engine+llm-no-numbered-names`, same run) reads 96.7906 / 90.5344 /
  81.9169 / 82.1093 / 81.8881 — the rule is worth **+0.21pp FTA**, Thunderbird **68.4% vs 65.1%**
  (+3.3pp), Mac −0.3pp. On the four hardest corpora `deepseek-reasoner` (`49571943967`) reads
  **GA 97.1375 / PA 94.3250 / FTA 73.9876** vs `deepseek-chat` 96.6625 / 94.3250 / 74.0378 at
  42,234 vs 9,783 tok/1k (4.3× tokens, 8.7× cost): the strong model still has no FTA advantage,
  only +0.48pp GA.

- **Complete evidence lets a model narrow a template.** Adoption could only widen because a
  bounded sample cannot prove a literal always appears; when every line a cluster holds is in
  the evidence and every one matches the proposal, a masked value the annotation keeps as text
  (`<HOSTNAME>` → `http.requests.mapreduce`) can be restored without erasing a literal. The
  oracle ceiling rises from **85.62% FTA / 91.14% PA / 97.39% GA** (PTA 86.27, RTA 85.10) to
  **87.13% FTA / 91.67% PA / 97.55% GA** (PTA 87.81, RTA 86.59); the deterministic engine is
  bit-identical and `engine+oracle-no-narrowing` reproduces the previous ceiling exactly. A
  streaming line that does not fit the narrowed template withdraws it onto the widened one.

- **Complete-evidence narrowing regressed the real model and ships off.** The opt-in run on
  `e502229` (`deepseek-chat`, all 16 corpora) reads **GA 96.7469 / PA 89.7156 / FTA 79.7623**
  with narrowing against **GA 96.7906 / PA 90.5375 / FTA 81.9087** without it; Hadoop −6.0,
  Spark −6.1, Zookeeper −6.2, Mac −4.8 and Linux −4.3 FTA. Raw answers (`inspect-wrong`, run
  `49543570204`) show the model narrowing `attempt_<NUM>_<NUM>_m_<NUM>_<NUM>: Committed`
  (30 Spark lines) and `Server environment:java.vendor=Oracle Corporation`, which the annotation
  masks `<*>`; complete evidence proves constancy across a cluster's lines, not that the position
  is semantic text. Default `controlPlane.narrowOnCompleteEvidence` is now `false`; the oracle
  ceiling ships at 85.62 / 91.14 / 97.39 and the opt-in system `engine+oracle+narrowing` keeps
  the rejected experiment's 87.13 / 91.67 / 97.55 measured in CI.

- **A keyed bracket frame is a typed switch, not a value.** Mac writes
  `platformWoWEnable: WWEN[disable]` / `WWEN[enable]` and the annotation keeps the frame literal,
  but `claimDiscriminator` refuses every keyed position. A keyed vocabulary where every spelling
  is a letter-led word inside a `[`…`]` frame is now read as text; plain-word keyed values
  (`EventType: CONTAINER_START|CONTAINER_STOP`) and mixed pairs stay `<*>`. All sixteen corpora:
  **GA 96.6469 → 96.7344, PA 90.5031 → 90.5906, FTA 81.7276 → 81.7589** (PTA 81.7063 → 81.7316,
  RTA 82.0055 → 82.0422), Mac GA 83.0 → 84.4, PA 77.2 → 78.6, FTA 67.2 → 67.7, fifteen corpora
  bit-identical; oracle ceiling **85.62% FTA / 91.14% PA / 97.39% GA** (PTA 86.27, RTA 85.10).
  `engine-no-keyed-bracket-frame` reproduces the previous engine exactly.

- **Hybrid refreshed on the digit-name engine.** Run `49472036529` (`deepseek-chat`, commit
  `505d998`, all sixteen corpora) reads **GA 96.7031 / PA 90.4469 / PTA 81.8803 / RTA 82.1048 /
  FTA 81.8662** at 9,624.5 tok/1k and $0.1471, against the engine's 96.6469 / 90.5031 / 81.7063 /
  82.0055 / 81.7276: +0.14pp FTA, −0.06pp PA, +0.06pp GA, inside the ±0.5pp repeat band. HPC moves
  with the engine (+4.61pp FTA, hybrid ties engine at 83.33); Android +1.19, BGL +1.69 and
  HealthApp +1.33, twelve corpora tie and Thunderbird gives up 2.00pp in this reading (the prior
  same-model reading lost 0.67pp there).

- **A closed vocabulary of digit-bearing names is text, not a distribution.** HPC writes one
  `NIFF` event per network interface (`ee0` ×45, `alt0` ×44, `scip0` ×2) and the annotation keeps
  each interface literal, but `claimDiscriminator`'s minority floor refused the rare two-line
  spelling. A closed position whose every spelling is a letter-led identifier carrying a digit
  now waives that floor while still requiring two sightings per alternative; quantities
  (`10000ms`) are digit-led and keep it. All sixteen corpora: **GA 96.3625 → 96.6469, PA 90.2187 →
  90.5031, FTA 81.4395 → 81.7276** (PTA 81.5240 → 81.7063, RTA 81.5979 → 82.0055), HPC GA 95.1 →
  99.6, PA 94.4 → 99.0, FTA 78.7 → 83.3, fifteen corpora bit-identical; the oracle ceiling moves
  on HPC to **85.59% FTA / 91.06% PA / 97.30% GA**. `engine-no-digit-vocabulary` reproduces the
  previous engine exactly.

- **DBSCAN `minPoints: 2` is not better at the same tokens.** The sweep
  (`engine+llm-minpoints2`, run `49463868061`, `deepseek-chat`, all sixteen corpora) reads
  **GA 96.2969 / PA 89.8594 / PTA 81.4898 / RTA 81.2836 / FTA 81.2709** at 9,554.8 tok/1k
  ($0.1460) against the same-commit default `minPoints: 3` at **96.4188 / 90.1688 / 81.7802 /
  81.7811 / 81.6612** (9,544.0 tok/1k, $0.1458): −0.39pp FTA / −0.31pp PA at flat cost, with
  HPC −3.45 and Hadoop −2.24. More multi-line sample groups did not make the value judgement
  sharper, so the default stays at 3 and the sweep id stays in the harness for regression.

- **The hybrid now ties the engine at 30% lower cost, after the literal gate and review
  removal.** On all sixteen corpora (`deepseek/deepseek-chat`, 32,000 lines, run `49337072912`
  on commit `fb64194`) the model-driven path reads **81.63% FTA / 90.18% PA / 96.44% GA**
  (PTA 81.83, RTA 81.67) against the engine's **81.44 / 90.22 / 96.36** at zero tokens and
  9,438 tokens per 1,000 lines ($0.00451/1k, **$0.1442** for the pass). The +0.19pp FTA and
  −0.04pp PA are inside the ±0.5pp repeat band, so this is parity, not a win — and **+0.6pp
  ahead of LILAC**. It gains on BGL (+0.85), HealthApp (+1.33), Android (+0.60) and Mac
  (+0.30), ties eleven corpora and gives up 0.01pp on Thunderbird. Before the gate the same
  path read 77.75% FTA / 85.20% PA at 13,460 tokens/1k. Ablation in the same run: template
  review added **+0.12pp FTA / +0.02pp PA** inside the noise band at **+4,022 tokens/1k
  (42.6% more tokens, $0.2057 vs $0.1442)**; the verdict was `removable`.

- **The hybrid is 3.7pp behind spending nothing.** _(Pre-gate reading, kept for the record.)_ On all sixteen corpora
  (`deepseek/deepseek-chat`, 32,000 lines, one dispatch) the model-driven path reads **77.7% FTA
  / 85.2% PA / 95.8% GA** against the engine's **81.4 / 90.2 / 96.4** at zero tokens, and 3.3pp
  behind LILAC. It wins on two corpora (HealthApp +5.3, BGL +0.8), ties on three and loses on
  eleven; on Android it also loses 11.0pp of grouping, which is the model regrouping lines Drain
  had already grouped correctly. The ceiling (89.0) says the path can carry 11.3pp more than the
  model delivers, so the constraint is the model — recorded rather than acted on, because the
  default stays deterministic until a repeat beats it.

- **The same commit reads two different answers.** `a31b8f1` and `423dd50` differ by eight lines of
  `docs/evaluation.md`; the two runs read HDFS **100.0% vs 92.9%** and **80.9% vs 78.2%** on the
  shared four corpora. Sampling is deterministic (index hash, not `Math.random()`) and every call
  pins `temperature: 0`, so the spread is the provider's. Single-run resolution is therefore
  **±1.5pp of macro FTA and ±7pp per corpus**: the +9.0pp from narrowing the repairs is three
  times the floor, and every smaller delta in `docs/evaluation.md` — including the ablation
  verdicts — is one sample until repeated.

- **A perfect answer parses worse than no answer, on two corpora.** `engine+oracle` may only equal
  or beat the engine; on parsing accuracy HPC reads 94.5 → **90.8** and Android 85.1 → **81.7**,
  with grouping down 4.5 and 4.8pp, while FTA still rises, so the macro average hides it. The
  answer handed in is correct by definition, so the loss is in the control plane — per-cluster
  adoption selecting a template worse than the per-line templates Drain already held. Recorded as
  the next fix rather than folded into a headline.

### Removed

- **Template review.** Measured in the full hybrid run above as +0.12pp FTA and +0.02pp PA
  inside the ±0.5pp noise band for 4,022 extra tokens per 1k lines; the ablation verdict is
  `removable`. The stage, its `TemplateReviewer`, its configuration block and its statistics
  were deleted, and the benchmark's `engine+llm-no-review` ablation entry went with it.
  Hybrid cost drops from $0.2057 to $0.1442 per 32,000 lines (−29.9% total tokens) with no
  measurable accuracy change.

### Fixed

- **A numbered instance name is text, not a value.** The literal gate licensed erasing any
  digit-bearing literal because the masker declines some numbers (`v2.`, `16K`), so a model
  answer could turn Thunderbird's `via eth1` into `via <*>` (16 DHCP rows), flatten
  `sda1 sda2 sda3 sda4` into `<*> <*> <*> <*>` and erase `vesafb0`. A lowercase word followed by
  one trailing digit (`NUMBERED_NAME`) is excluded from the digit licence unless the masking chain itself
  reads it as a value; switch `controlPlane.numberedNamesAreLiterals` (default `true`), tests in
  `perClusterAdoption.test.ts` and `tuning.test.ts`, deterministic engine and oracle ceiling
  bit-identical. Hybrid ablation `engine+llm-no-numbered-names` prices the change.

- **A narrowed template could deny a later member of its own cluster.** Adoption narrowing is
  licensed only on complete evidence, and the parse path withdraws the narrowed entry when a
  later line widens the cluster or does not match the registered template; switch
  `controlPlane.narrowOnCompleteEvidence`, tests five in `ClusterAdoption.test.ts` and four in
  `perClusterAdoption.test.ts` (adopt, refuse on differing member, switch off, withdraw on a
  later line, token-count guard).

- **A keyed bracket-frame vocabulary was read as a value.** `platformWoWEnable: WWEN[disable|enable]`
  lost 28 Mac lines their literal (GA/PA +1.4pp, FTA +0.5pp on that corpus) because a keyed
  position is always refused. `claimDiscriminator` now exempts a keyed position whose every
  spelling matches `^[A-Za-z][\w.-]*\[[\w.-]+\]$`; switch
  `eventSeparation.keyedBracketFrame`, tests four in `eventSeparation.test.ts` (separate keyed
  bracket frames, refuse a two-spelling keyed plain-word vocabulary, refuse a mixed pair, switch
  off).

- **A closed vocabulary of digit-bearing names was read as a value distribution.** `ee0`, `alt0`
  and `scip0` are network interfaces HPC reports one event per; the rare interface has two lines
  and the minority floor refused the split, costing 91 lines their literal (HPC PA 94.45 → 99.0,
  FTA 78.72 → 83.33). `claimDiscriminator` now waives the floor when every spelling at the closed
  position matches `^[A-Za-z][\w.-]*\d[\w.-]*$` and every alternative still has at least two
  sightings; digit-led quantities keep the floor (the looser "a letter and a digit anywhere" rule
  cost Zookeeper 2.9pp of FTA). Switch: `eventSeparation.digitVocabulary`; tests: four in
  `eventSeparation.test.ts` (separate a digit-name vocabulary, keep the floor for quantities,
  keep it for a one-sighting name, switch-off).

- **An unsampled cluster was outside the literal gate.** `selectAdoptionTargets` held a
  cluster that contributed no sample to `opensSymbolicToken` only, so a sibling's answer
  could erase ordinary event words: in Thunderbird's reasoner run the answer
  `<*> <*> <*> <*>` (for `sda1 sda2 sda3 sda4`) rewrote `(root) CMD (run-parts …)` and
  `[ib_sm_sweep.c:1455]: No topology change`, whose words carry no digits. An unsampled
  cluster now has to pass the same widening and literal gate as a sampled one, plus the
  symbolic-token rule; a narrowing answer is refused there too. Oracle ceiling moves only
  on Thunderbird (FTA 78.64 → 76.41) because the oracle also erases those words — the
  trade the literal gate was built to take — and fifteen corpora are unchanged:
  **85.31% FTA / 90.77% PA / 97.02% GA**; engine bit-identical.

- **A placeholder-only template renamed every line of its arity.** A learned answer with
  no literal anchor (`<*> <*> <*> <*>`) matches every line of that token count; matching it
  from the registry's wildcard bucket outranked the narrower Drain template a line already
  had, so 105 Thunderbird lines were reported as one collapsed event. `matchSync` now
  falls back to Drain's event when the registry template carries zero literal weight and
  Drain holds one that carries literal text; when `drain.match` itself returns the
  placeholder-only cluster on a similarity tie (three `IRQ<n> used by override.` lines in
  Thunderbird), a scan picks the matching template with the most literal text. Adoption
  is still allowed (the oracle keeps such answers); only the stealing is stopped. Tests:
  the unsampled literal gate and narrowing refusal in `ClusterAdoption.test.ts`, and a
  pipeline test with four same-arity clusters in `perClusterAdoption.test.ts`.

- **A failed provider published a zero-token hybrid row.** A dispatch that passed
  `deepseek/deepseek-reasoner` as the model id reached the API as
  `deepseek/deepseek/deepseek-reasoner`; every call failed, the pipeline degraded to the
  deterministic template (the right behaviour in production), and the benchmark printed a hybrid row
  equal to the engine at 0 tokens and $0 with no failures — indistinguishable from a free hybrid that
  merely tied. `resolveProvider` now strips one `deepseek/` prefix and the label keeps one vendor
  prefix; `PipelineStats.providerErrors` counts provider exceptions per run (and persists);
  `benchmark/systems.ts` fails a dataset whose provider recorded errors, so `--strict` stops a paid
  dispatch instead of publishing a degraded row. Tests: the prefix alias in `provider.test.ts` and a
  seam test asserting a rejecting provider fails the hybrid system.

- **A framed placeholder swallowed a sibling event.** `collidesWithEvent` asked `isPlaceholder`
  per position, which recognizes whole-token placeholders only; once a merge could write
  `port:<*>` (the doc-60 fix), the collision check compared `port:<*>` against a sibling's
  `port:12345` as incompatible literal text and let the adoption through, collapsing the two
  events. Coverage now uses the generality order at every position, so `port:<*>` covers
  `port:12345` and `port:<NUM>`, while a different literal frame (`host:<*>`) or a narrower
  literal does not collide.

- **An unsampled cluster opened a framed symbolic token.** `opensSymbolicToken` had the same
  whole-token blind spot: `****` → `<*><*>` was read as carrying no placeholder and passed.
  It now tests `hasPlaceholder`, so a placeholder framed inside a token cannot open a symbol
  the masking chain refused.

- **A typed framed placeholder replaced a literal its strict pattern refuses.** The generality
  order reads every placeholder as `\S+`, so a merge of `worker port:<NUM> now` onto
  `worker port:a1 now` passed the digit licence and wrote a template whose strict pattern
  denies the target's own line (`<NUM>` matches digits only). Merge widening now requires each
  renamed literal token to satisfy the replacement token's compiled strict matcher; `port:<*>`
  still covers any value and `port:<NUM>` still covers `12345`.

- **A model answer could erase a word the masker never called a value.** Read against four corpora
  (`inspect-wrong.yml`, `deepseek-chat`), the hybrid's failures were mostly widenings of literals:
  `overlap:false` → `overlap:<*>` on 52 lines, `ret:false` → `ret:<*>` on 33, `com.apple.<*>:`
  swallowing an event name on 166 Mac lines, and `<*> TrustedInstaller <*>.` on Windows. A
  widening may now erase only a literal the masking chain treats as a value or one that carries a
  digit; boolean words, event names and package prefixes are refused and the template keeps them.
  The gate is applied in per-cluster adoption and merge widening.

- **The merge rewrite took the gate on its evidence clusters but not on the template it
  overwrote.** `widenOntoEvent` rewrites the registered template even when that cluster is
  outside the partition, and the literal gate was only consulted for evidence clusters with a
  recorded template. A merge could therefore erase a word (`worker false logged in now` →
  `worker <*> logged in now`) that no gate ever approved. The rewrite itself now has to pass
  `isWidening(..., isValueLiteral)` against the template in force.

- **A framed placeholder was read as a conflicting literal.** `port:<*>` is not a whole-token
  placeholder, so the merge reconciliation treated it as a second literal and refused the merge
  outright, dropping a valid widening (`worker port:12345 now` → `worker port:<*> now`).
  `hasPlaceholder` and the generality order now reconcile a framed placeholder with the literal
  it generalises; the literal gate still licenses every erased segment. Oracle ceiling unchanged
  at 85.45 / 90.79 / 97.04, engine bit-identical 96.3625 / 90.2187 / 81.5240 / 81.5979 / 81.4395.

- **A narrower template could pass as a wider one when a placeholder sat beside punctuation.**
  `isAtLeastAsGeneralToken` matched the proposed pattern against the template text itself, so
  `<*>>.` read `<*` as a value and `>` as its literal and accepted `<ISBindingImageDescriptor:
<*>>.` on 20 Mac lines (and five more in the same shape) as a generalisation of `<*>.`. The
  comparison now builds a concrete witness — each placeholder replaced by a private-use character
  — before matching, and rejects the narrower proposal.

- **CodeQL flagged the trailing-punctuation regex as quadratic.** `[)\],.;:!?]+$` was run over a
  token with no length bound; the rule now walks the token from the end with the same character
  set, linear in token length, and the behaviour is unchanged.

- **DG deleted the punctuation that closes a digit token.** HPC writes
  `boot  (command 1911)`; a reflection answer carries the literal value
  `boot (command 1911)`, and replacing the whole token with `<*>` produced
  `boot (command <*>` — the closing `)` disappeared with the number. In the recorded
  HPC answers this cost 67 `boot` lines, 66 `wait` lines and four smaller templates.
  DG now replaces the digit run and keeps trailing `)]...,;:!?` punctuation, so the
  template is `boot (command <*>)`. Replayed against the same recorded answers, HPC
  FTA recovers **62.4 → 75.3** (PA 83.5 → 90.5, GA unchanged); a real-model run
  confirms the move.

- **An octal escape was read as a path and blocked the wildcard fold.** HPC writes a
  component name as `\042alt0\042`; a model answer of `\042<*>\042` was turned by
  `typePaths` into `<PATH><*>\042` because `\042` carries word characters. DG then skipped
  the token and the template no longer matched the annotation. `typePaths` now leaves a
  backslash-led match with no letter alone, so the escaped wrapper reaches DG and folds to
  `<*>`. This is a robustness fix on the post-processor; it is not the cause of the HPC
  reading above and leaves the sixteen-corpus engine, ceiling and ablation unchanged.

- **A stalled provider response hung a whole run.** A repeat-protocol dispatch reached
  Android on its first run and then produced no log line for **two hours and forty-eight
  minutes** until the job was cancelled at its three-hour limit: the request was accepted,
  the HTTP response never arrived, and the AI SDK waited forever because no timeout was
  configured. `OpenAICompatibleProvider` now bounds every request by `requestTimeoutMs`
  (default 120,000 ms) with an AbortController passed to the SDK; a timeout is re-raised
  rather than misread as an unsupported endpoint or retried through the text fallback, so
  the batch parser's existing degradation — keep the deterministic template — actually runs.
  A wire-level contract test stands up a real socket that never replies and asserts the
  provider gives up in well under the budget after one request.

- **The last nine answers a repair rewrote are now left alone.** Handed a perfect
  answer, `PostProcessor.correct` still changed nine distinct annotations across the sixteen
  corpora (556 before the first narrowing): a URL split into `<HOSTNAME><PATH>` (of 117 raw-line
  URL tokens the annotation keeps 6 literal and masks 111 as one value, never splitting), DG
  rewriting `(0/0),` and `(v001` because every one of the 17 gold tokens it fired on starts with
  `(`, CV merging `<*><*>` inside `ComponentInfo{<*><*>.<*>}` and `<*>:<*><*>` where all 15 gold
  tokens carry punctuation, `typePaths` reading the `\` in `Core: <*>\cbscore.dll` as a new
  path after a placeholder, and an email/host inside a parenthesised attribution where the only
  raw-line email the corpora keep literal is `(bhcompile@bugs.build.redhat.com)`.
  `benchmark/postprocess-ablation.ts` now reports **0 annotations changed**; ceiling 89.56% →
  **89.64% FTA / 91.32% PA / 97.07% GA**, engine figures unchanged and sixteen corpora
  bit-identical. PostProcessor coverage 100% on all four dimensions.

- **An answer that was not asked about may not erase a name.** Three writes in the adoption
  gate replaced a template with a broader one. HPC asks two questions about two events that
  differ in one fan position — one writes `****`, one a number — and the numeric answer, which
  was correct, also _matched_ the `****` cluster; adoption widened that cluster onto it and 79
  lines became the neighbour's event. Android is the same shape: `getTasks:` and
  `getRunningAppProcesses:` are 5/6 identical, `decide` reads them as one event, and the merge
  manufactured `<*>` out of two different literals, costing 118 lines the method name their
  annotation keeps. A fourth write typed `java.net.NoRouteToHostException` as a host, because
  `net` and `io` are real suffixes. Adoption now knows which clusters contributed a sample to
  the answer, a cluster outside that set may only be adopted as a duplicate, a sibling's answer
  may not open a token the masker refused to call a value, a merge may not invent a wildcard out
  of two spellings, and a dotted name that continues with a capitalised segment is an identifier
  chain. Ceiling 89.04% → **89.56% FTA**, 90.61% → **91.30% PA**, 96.36% → **97.07% GA**, with no
  corpus below the engine on any of the five metrics. `verify-ceiling` compares all five now;
  FTA alone passed every one of these defects.

- **The control plane rewrote correct answers.** `PostProcessor.correct` runs eleven repair
  rules over every model answer before the per-cluster adoption gate; the rules were ported from
  LogBatcher, where they exist to fix an answer that does not describe its own lines. Applied to
  one that does, a repair can only make it different, and the difference was measured: `<*>:<*>`
  became `<*>` (4,409 gold token positions write the pair), `uid=<*>` became `<*>` (7,045 write the
  keyed form), `NameSystem.addStoredBlock:` became `<HOSTNAME>`, `tree/torus` became
  `tree<PATH>`, and `allDrawn= false` became `allDrawn= <*>`. The perfect-model ceiling — the
  shipped pipeline answered with the corpus's own annotation — read **64.6% FTA against the
  engine's 81.4%**, so no model could beat no model. Each rule is now narrowed to what the
  evidence licenses: a word-glue only when the glue is letters (`abc<*>`), never two variables in
  one token, a hostname only when its last label is a lower-case TLD, a path only at a token
  boundary, two tokens are never merged into one, and the variable vocabulary is the one word the
  sixteen corpora agree on (`root`, replaced 418 times and kept none). The ceiling reads **89.0%
  FTA / 90.6% PA / 96.4% GA**, +24.4pp, and `benchmark/verify-ceiling.ts` now fails CI whenever a
  perfect answer scores below no answer on any corpus.

- **A value rule took the line's own bracket with it.** `URI` claims everything after a scheme,
  and its span ran to the end of the token, so Hadoop's `Default file system [hdfs://host:9000]`
  became `[hdfs://<URI>` — a template _shorter_ than every line it stands for. A template that
  drops a character its members carry also admits lines it has never seen, which is the one
  direction a template may not move. The rule is now a subclass of drain-ts's abstract instruction
  (`UriMaskingInstruction`) because "is this `)` mine?" is a counting question: a closer belongs to
  the value when the value opened it (`x(y)` keeps its parenthesis, `(x)` does not, `a(b)c)` leaves
  the last one to the line). `splitFramingClosers` is exported for chains that claim a whole token
  of their own, and the test suite asserts the invariant for **every rule in the chain** — masking a
  probe line may replace text with a placeholder, never change its balanced brackets. Published
  figures unchanged (the corpora that carry a bracketed URL are annotated with a token-level span
  this engine cannot write anyway), sixteen corpora bit-identical.

- **A baseline detector that never forgot was a leak with a slow sweep.**
  `BaselineAnomalyDetector` kept a `Map` that grew once per distinct signature for the life of the
  process, and its "went silent" pass iterates every tracked signature on every window, so the
  growth was paid on each window as well as held in memory. `maxTrackedSignatures` (default
  100,000) caps it, and the signature evicted is the least recently observed one — which is also
  the one silent longest, and whose series can no longer report a drop, so capacity eviction and
  the silence rule agree about what "old" means. First sightings are admitted after the window has
  been read, so a signature observed in the current window is never the one dropped for another.

- **`@agentix-e/log-parser-cli` can be executed.** The package exported `createCLI()` and declared
  no `bin`, so `npx @agentix-e/log-parser-cli parse -i app.log` — the command the quickstart and the
  package table recommend — had no entry point behind it. Every unit test called the factory and
  passed. `src/bin.ts` now runs the program against `process.argv`, `package.json` maps
  `log-parser` to it, the build emits it, and `commander` moved from `peerDependencies` to
  `dependencies` because a CLI's parser is a runtime dependency. CI executes the built entry
  (`--help`, `parse`, `stats`) so the surface cannot regress silently.

- **`GET /api/v1/metrics` is no longer described as Prometheus-compatible when it is not.** The
  endpoint returns JSON, and a Prometheus scrape reads the text exposition format: a collector
  pointed at it reports a parse error rather than a metric. The test that covered it was named
  "returns prometheus-style metrics" and asserted `JSON.parse`, which is how the label survived.
  `/api/v1/metrics` keeps its JSON (existing consumers do not break) and the new `/metrics`
  serves `text/plain; version=0.0.4` with `# HELP`/`# TYPE` for every sample.

- **The quickstart documented a flag that does not exist.** `parse --format table` was in the
  CLI example; `--format` was never implemented, so the line failed with an unknown option.

- **A window in which nothing was logged is now a window.** `TimeWindowAggregator.advance()`
  emitted only the windows it held a bucket for, so a quiet minute produced no snapshot and
  `BaselineAnomalyDetector` was never asked about it — which made "the service stopped logging",
  the regression a baseline exists to catch, unreportable by any configuration of the shipped
  components. Silent windows are now emitted as empty snapshots, the way a histogram with
  `min_doc_count: 0` keeps its empty bins, bounded by `maxEmptyWindowsPerAdvance` (default 10,000;
  a busy window is never dropped to satisfy the bound) and counted in
  `stats.emptyWindows` / `stats.emptyWindowsSkipped`. `emptyWindows: 'skip'` restores the previous
  series and rejects any other value instead of silently meaning `'emit'`.

- **`level=information` is readable from a line.** `information` was declared in the alias table
  but unreachable: every token extractor capped the level word at nine letters, so an eleven-letter
  spelling truncated to `informatio`, normalised to nothing, and fell through to `unknown`. A
  `normalize('INFORMATION')` test kept the alias "covered" while the path from a line to it was
  never exercised.

- **An anomaly signal reports a template, not a signature.** The silent branch passed the signature
  where `judge()` expects a template; with `groupBy` a signature is `template\u0000group`, so the
  public `template` field carried an invisible separator and a group value while a live bucket
  carried the template. The baseline now remembers the template it learned.

- **A rolled-up bucket key names the period it reports.** `rollupSnapshots` kept the largest
  contributor's key, so a key documented as `windowStart` + signature named a window the rolled-up
  snapshot no longer described, and the same period produced different keys depending on how its
  counts were split. The key is recomputed from the reported window; `mergeSnapshots` output is
  unchanged because its window never moves.

### Added

- **A `minPoints` sweep for the DBSCAN density floor.** `engine+llm-minpoints2` moves
  `dbscanMinPoints` from 3 to 2 while every other knob and mechanism stays at the measured
  default, so the benchmark can price the sampling density itself. On a real 372-line miss
  sample the default reads 5 multi-line groups (24 lines) and minPoints 2 reads 20 groups
  (54 lines): the model currently sees one line at a time for 437 of 447 answers.
  `benchmark/seam.test.ts` asserts the sweep is built from its own tuning rather than the
  defaults.

- **The repeat protocol.** A single run measures a system to about ±1.5pp of macro FTA and
  ±7pp per corpus — the same commit read HDFS 100.0% and 92.9% with seeded sampling and
  `temperature: 0` already in place. `benchmark/repeat-protocol.ts` runs the suite N times and
  reports median, min, max and half-range per metric and per corpus, the cost spread, and a
  comparison that calls a difference beyond noise only when it clears the larger half-range of
  the two systems. `benchmark/repeat.ts` is the CLI (`pnpm benchmark:repeat`, or the SOTA
  workflow's `repeat` input), and provider resolution is shared through
  `benchmark/provider.ts`. Eighteen unit tests pin the arithmetic.

- **`NoveltyDetector`, the half of anomaly detection a baseline cannot do.** A baseline detector
  learns a mean and reports deviation; the window in which an event type appears for the first
  time is the one it files away as history, so "a template I have never seen" was unreportable.
  `NoveltyDetector` remembers templates (or signatures, with `scope: 'signature'`) in a bounded
  seen-set and reports first sightings as `kind: 'novelty'`. Ageing is measured in _elapsed
  window indices_ taken from the snapshot's geometry, not in calls, so a caller using
  `emptyWindows: 'skip'` still ages its memory by real time; `retentionWindows` bounds the time,
  `maxTracked` bounds the size (least recently seen dropped first), and `bootstrapWindows`
  remembers without reporting for a detector attached to a system already running. The signal
  carries `observed` and `scope` instead of a sigma, because a first sighting has no expectation
  to deviate from.

- **`composeAnomalyHooks`, so one window can feed several mechanisms.** The engine keeps a single
  `anomalies` array on purpose; the hooks stay separate detectors with separate state. Signals
  come back in the order the hooks were given and are not re-sorted, because a deviation is
  measured in standard deviations and a novelty in events, and ranking one against the other is
  how a chart ends up comparing a first sighting with a spike.

- **Detector state that survives a restart.** `BaselineAnomalyDetector` and `NoveltyDetector` now
  serialize: `toSnapshot()` writes a versioned body (`version: 1`, `detector: 'baseline'`), and
  `fromSnapshot()` reads one back after validating every field — an unknown version, another
  detector's snapshot, a non-finite mean, a negative variance, a duplicate signature, or more rows
  than the detector is configured to hold is refused with a message that names the field. The body
  carries state, not policy: `alpha` and the thresholds belong to the process that starts, while
  the novelty `scope` is written down because rows keyed by template and rows keyed by signature
  are not the same memory. A restarted process therefore reports the drop it would have reported
  instead of staying silent for a warm-up.

- **`DeepPartial` for layer configuration, and a merge that is deep by construction.** `layers:
{ dataPlane: { enabled: false } }` is what a caller writes to turn one switch off, the pipeline
  has always merged it deeply, and `Partial<PipelineLayerConfig>` rejected it at compile time —
  a type that refuses what the code accepts. The merge is now one recursion instead of a
  hand-written block that had to name every nested object twice, so a nested default added to the
  type can no longer be forgotten in the merge. `pipeline.layerConfig` exposes what was resolved.

- **`pnpm pack:verify`, a check on the tarball rather than the tree.** Packs all seven published
  packages, unpacks them, and asserts what the manifest promises: every `files` entry that exists
  in the package is in the tarball, every `main`/`module`/`types`/`exports` target exists, every
  `bin` exists and starts with a shebang, every bare import in the built JavaScript is a declared
  dependency, and the packages load — including the CommonJS entry — from a scratch `node_modules`
  assembled only from tarballs. Then it runs the packed CLI. It is a step in CI.

- **`typecheck:tests`, because the test suite was never type-checked.** Each package's
  `tsconfig.json` includes `src` only, so 76 errors had accumulated in `tests/` — and several were
  the tests being wrong about the API rather than the API being wrong: a benchmark configured
  `config.preprocess` where the data plane reads `preprocessor` (so the comparator applied no
  delimiters while the test passed), a progress type imported from a module that does not export it,
  a budget asserted in `maxUsd`/`maxTokens` where the pipeline takes `maxTotalTokens`/`maxCalls`, an
  engine name `'jaccard'` outside `'Drain' | 'JaccardDrain'`, and a `PlaceholderLexicon` built from
  tuples its constructor cannot read (the assertion held for a different reason than the one
  written). All 76 are fixed and the gate is in `pnpm ci`.

- **`GET /metrics`, a scrape a Prometheus can actually read.** Nine samples — six counters
  (`logs`, `drain_hits`, `drain_misses`, `cache_hits`, `llm_calls`, `llm_tokens`) and three gauges
  (`templates`, `cache_hit_rate`, `tokens_per_thousand_lines`) — written by `renderPrometheusMetrics`,
  which is exported so the format can be mounted on another router. A value that is not finite is
  omitted rather than written as `NaN`: a missing metric is what Prometheus already means by "this
  process did not report that", while a stored `NaN` looks like data.

- **`docs/server-and-cli.md`** documents the eight HTTP endpoints with bodies and status codes, the
  scrape configuration, the CLI's two commands and two flags, and which of the two to reach for.

- **Numeric severity levels can be read on the scale that produced them.**
  `new SeverityClassifier({ numericScale: 'python' })` maps `10/20/30/40/50` to
  `debug/info/warning/error/critical` instead of the pino/bunyan reading, which is one step apart
  everywhere. `0`–`7` stays RFC 5424 under both scales, because there the two ecosystems agree. The
  default remains `'pino'`; there is no `'auto'`, because the digits carry no evidence of their own
  numbering.

- **`examples/aggregation.mjs`, executed by CI**, asserts six things end to end: a silent window is
  emitted, a stopped service is reported as a drop, the drop names a template and not a composite
  signature, `information` is readable from a line, `20` reads differently under the two scales, a
  rolled-up key names the period it reports, and parsing composes with counting. Writing it found
  two errors in `docs/classification-and-aggregation.md`, both now fixed: the example read
  `snapshot.count` and `snapshot.groups`, which do not exist (`eventCount`, `buckets`), and
  `dropThreshold: 0.3` was presented as a ratio when both thresholds are multiples of the standard
  deviation.

- **Every published accuracy column now has its own chart, and the document's copy is checked.**
  The report page plotted one chart (template F1) and left grouping and parsing accuracy to a
  table, although the three columns do not rank systems the same way. `renderAccuracyCostChart`
  takes a `metric`, the benchmark writes `deterministic.svg` plus `.ga.svg` and `.pa.svg`, and the
  page embeds all three from the same artefact. Two rendering defects the wider titles exposed are
  fixed: a heading long enough to reach the legend drew two texts on top of each other, and two
  systems a few points apart in the "cost not disclosed" gutter drew overlapping labels (markers
  stay at their true y, labels are pushed apart by one baseline). The documented chart is now
  byte-compared with the run by `pnpm verify:numbers` — it was fourteen percentage points stale
  (67.5% on the image, 81.4% in the run) when the check was written. `renderAccuracyCostChart`
  also stops printing `55.0%` for an exact 55%: the integer test ran on `0.55 * 100`, which is
  `55.00000000000001` in binary floating point.

- **The benchmarked engine and the shipped engine are now proved to be the same engine.**
  `benchmark/seam.test.ts` runs the same lines through `buildSystems(['engine'])` and through
  `new LogParserPipeline()` and requires identical templates, so a harness that drifted from the
  product's defaults would fail a test rather than publish a number about a sibling that only
  exists inside `benchmark/`. It also pins that a hybrid system with no provider _throws_ instead
  of silently measuring the deterministic engine at zero tokens.

- **A published contract for mining text that is not a log, with an executable proof.** The
  engine's data plane has never known what a log line is — it tokenises, masks values and
  clusters the rest — but nothing user-facing said so, and nothing ran on non-log input. The
  new guide (`docs/generic-text.md`) states the six promises that make it a _general_ repeated-
  line miner (one template per shape, no template without shared text, the shape keeps its
  words, every line answered, idempotent memory, zero tokens), says what is _not_ promised,
  and works through a CSV export, a stack frame and an HTTP request line. Its assertions are
  executed by CI (`examples/generic-text.mjs`, wired into `pnpm example`), so the page cannot
  drift from the engine. `MaskingInstruction` and `AbstractMaskingInstruction` are re-exported
  from the core package: a caller who writes a chain for their own syntax should not have to
  add `@agentix-e/drain-ts` to their manifest to name its element type.

- **A `Qualifier::name` pair is two tokens, and the qualifier is a value when it carries a digit.**
  `::` is a separator the masking chain did not know, so `AirPort_Brcm43xx::syncPowerState` arrived
  at every value rule as one token, matched none of them, and kept a class name that Mac's
  annotation masks on six events. The reading is the same digit test the other rules use, applied to
  the one token shape they cannot reach. What makes it narrow is the position: `CCFile::captureLogRun`
  and `AppleCamIn::systemWakeCall` carry no digit and are the event's own wording, so they stay
  literal — 53 and 56 lines the previous round had used to conclude that a qualifier is _never_ a
  value. **PA 89.9031% → 90.2187%, FTA 81.2889% → 81.4395%**, Mac PA 72.15 → 77.20 and FTA
  64.76 → 67.17, GA unchanged, fifteen corpora bit-identical, zero tokens. The broader form of the
  same idea — a digit anywhere makes an identifier a value — was measured on the same run and
  refused: macro PA 89.90 → 82.50, FTA 81.29 → 72.74, Apache PA 100.0 → 57.6. `engine-no-qualifier`
  reproduces the previous two rows exactly. A census of the sixteen slices finds the rule touching
  **157 lines, all in Mac** — the number doc 43 had counted as wanting the reading.

### Fixed

- **`toAbstractTemplate` abstracted fewer names than the chain emits.** The placeholder
  vocabulary is hand-maintained, and the pipeline builds its own from the configured chain, so the
  two agreed only while every new rule remembered to register. `QUALIFIER` did not: the pipeline
  answered `ARPT: <*>: <*>::syncPowerState` and the public helper answered
  `ARPT: <QUALIFIER>::syncPowerState` for the same template, which is the string `templateIdentity`
  exports as a dashboard label and the string a consumer's own scoring sees. Mac's template F1 read
  67.17 through one path and 64.76 through the other. The name is registered now, the invariant test
  that caught it gained the behavioural half (every name the chain emits must abstract to `<*>`
  through the public helper), and `benchmark/masking-ablation.ts` — which scores through that helper
  — reads Mac 64.8 → 67.2, matching the harness that publishes the number.

- **The self-consistency gate read a template against the wrong text.** It asked whether a
  template admits its own member by comparing it with the line's _masked_ rendering, and a mask can
  be coarser than the template mined from it: the template kept `com.apple.` as text, the chain had
  read the whole token as `<HOSTNAME>`, and the two could never meet — while the text the line
  actually wrote, `com.apple.bsd.dirhelper`, satisfied the template exactly. The previous release
  published **56 Mac lines as "denied by their own template"**; all 56 were admitted. The gate now
  reads two witnesses — the masked text loosely, the line's own text strictly — and an `or` can only
  add an admission, so every corpus that reported zero still reports zero. The published column is
  now **0 of 39,116,723 lines**, and the number came from a re-run rather than from an argument.

- **`match()` and `parse()` disagreed on the loose tier.** `parse()` classifies a line whose
  structure matches but whose placeholder _type_ does not; `match()` answered `null` for the same
  line, so a consumer that parses in one process and classifies in another got an answer only one of
  the two could reproduce. `match()` now reads the same three tiers — the registry's loose lookup and
  a loose fallback in the structural memory — and the full-scale `unmatched` column is what that
  change is measured by.

### Known

- **A cluster can hold a literal its own members contradict.** Drain groups by similarity, so a line
  joins a cluster whose template reads one position differently — `storage.BlockManagerMasterEndpoint:`
  against `BlockManagerMasterEndpoint:`, `MB` against `GB` — and that line is then refused by the
  template it belongs to. On the full Spark log that is **33,947 lines of 16,075,117**. Reading the
  divergent position as a value repairs every one of them (Spark's first 300,000 lines go from 7,244
  unmatched to 0) and costs the benchmark **GA 96.36 → 90.96, PA 90.22 → 85.68, FTA 81.44 → 80.27**,
  because rewriting a cluster's template resegments the corpus through the data plane's prefix tree.
  The stage ships off, and `engine+literal-variance` is the one ablation here that _adds_ a mechanism
  rather than removing one: it keeps the price a measurement in CI instead of a paragraph. The repair
  belongs at insert time — in the merge decision that admitted the line — not in a post-hoc rewrite.

### Added

- **A date written in words is one value, when it is bracketed.** Apache's error log opens every line
  with `[Sun Dec 04 04:49:06 2005]`; `NUM` took the day, the time and the year and left the weekday
  and the month as literals, so one event filed itself under seven weekday names times twelve month
  names — the full 51,978-line corpus read **365 templates where its annotated slice has 29**. The new
  `ALPHA_DATE` rule claims the whole bracketed run and the same corpus reads **32**. The bracket is the
  licence: claimed anywhere, the same run costs **Linux GA 81.2 → 35.75 and macro GA 96.36 → 93.52**
  with PA flat, because Linux writes `… at Fri Jun 17 07:07:00 2005` and annotates it
  `… at <*>:<*>:<*>` — three values, not one. Bracketed, the sixteen corpora are **bit-identical to
  four decimal places**; ablated in CI as `engine-no-alpha-date`
  (`benchmark/results/alpha-date.*`).

- **`HYPHEN_HOST` is its own placeholder.** The hyphenated-host rule (`msra-sa-41:8030`,
  `mesos-master-1:48869`) wrote `<HOSTNAME>`, whose pattern demands a dot. Nothing noticed until a run
  template was validated against the line it came from: `<HOSTNAME>:<NUM>` cannot validate
  `mesos-master-1:48869`, so the template **denied 371,903 of its own 16 million members** on the full
  Spark log. The rule now emits `<HYPHEN_HOST>` with its own pattern; the sixteen corpora are
  bit-identical, because both names abstract to `<*>`. What changed is whether the template is true.

- **Structural recall opens the width the template is filed at.** The tier is the last one: it answers
  when both the registry and the data plane's matcher have declined. It searched under the line's token
  count _before_ masking, and a span mask changes that count — `[Fri Jun 10 11:32:27 2005]` is five
  tokens unmasked and one (`[<ALPHA_DATE>]`) in the template mined from it. The tier held the answer and
  returned `null`, leaving **180 Apache lines with no template at all**, one bucket away from the row
  that described them. Recall now opens both widths: the corpus reads **0 unmatched** and its distinct
  template count falls **33 → 32**, because the residue those lines were rendering stops existing. One
  single-variable measurement, both directions (33 / 180 without the second width, 32 / 0 with it).

- **`benchmark/full-scale.ts` — the run the slices cannot replace.** Thirty-nine million lines across
  thirteen full corpora, with no oracle and therefore no accuracy claim: every line must be admitted by
  the template the memory holds for it, and none may be left without one. Batches of 50,000 against one
  pipeline, two passes (the memory's _final_ answer is what a reader gets tomorrow), throughput and peak
  RSS reported per corpus. `--merge` combines sharded runs in corpus order.

- **`benchmark/verify-numbers.ts` — a published number is a claim about a run.** Eighteen figures in
  `README.md` and `docs/evaluation.md` are read back out of the artefact and compared at the precision
  the prose prints; the SOTA job fails when one has stopped being true. Its first run found five: the
  reference-points row still said 87.2% / 78.8% two rounds after the engine read 89.9% / 81.3%, and two
  per-corpus sentences carried the FTA of a corpus from before the mechanism that fixed it. A second
  mode, `--full-scale`, reads the thirteen-corpus table back from `full-scale-{a,b,c}.json` and compares
  the counts exactly (33 and 32 are different claims); it is a local gate because it needs 5.4 GB of raw
  corpora, and it fails when those artefacts are absent rather than passing without evidence. Rates are
  printed and not gated: `Lines/s` describes the host, not the engine.

- **The name before a call is a value.** Four positions now read one way: a bundle id whose entity
  is a single label (`com.apple.Addres(31211)` → `<*>(<*>)`, 58 Mac lines), a parameterised class
  used as a call target (`IOThunderboltSwitch<0>(0x0)::listenerCallback`, 36 Mac lines), a `jvm_`
  worker id (`jvm_1635735334421_0001_m_000000_0`, 10 Hadoop lines) and a source file name that
  `HOSTNAME` was reading as a host (`Source file=idotransportmgr.cpp`, 35 BGL lines). The first two
  are new rules, `BUNDLE_CALL` and `GENERIC_CALL`; the third adds `jvm` to the closed list of
  `COMPOSITE_ID` kinds; the fourth is a guard on `HOSTNAME` — a host name never ends in `.cpp`. What
  licenses the two new rules is the **call**, not the separator: 53 Mac lines keep
  `CCFile::captureLogRun` literal, so a blanket "the `::` qualifier is a value" rule stays refused.
  Worth **PA 89.3812% → 89.8531%, PTA 81.0628% → 81.3499%, FTA 80.9818% → 81.2701%**, GA and FGA
  unchanged at 96.3625 / 92.2749; Mac PA 67.40 → 71.35 and FTA 63.55 → 64.46, Hadoop PA +1.05, BGL
  PA +1.75, thirteen corpora bit-identical. Ablated in CI as `engine-no-value-namespaces`
  (`benchmark/results/annotation-conventions.*`), with `PRE_NAMESPACE_INSTRUCTIONS` rebuilding the
  two changed patterns rather than sharing them — a test asserts the two chains differ in exactly
  these four positions.

- **The selector index belongs to the method name.** Mac writes `__73-[NetworkAnalyticsEngine
observeValueForKeyPath:…]_block_invoke` and its annotation is `<*>-[…]` on all 26 lines that carry
  one; `NUM` claimed only the digits and left `__` in front, a template no oracle contains. The
  lookahead on `-[` is the licence — Objective-C's method-signature bracket — so an underscored
  number anywhere else keeps the numeric reading. Worth **PA 89.8531% → 89.9031%, FTA 81.2701% →
  81.2889%**, GA unchanged, Mac PA 71.35 → 72.15, every other corpus bit-identical. Ablated as
  `engine-no-objc-selector`.

- **A refusal now carries a verdict.** `annotation-claims` prints one per claim — `refused` while the
  annotation reads the position the other way, `reversed` when the reading was implemented and lost at
  the template level despite winning at the position level, `reopen` when a refused ratio flips — and
  `--strict` fails the CI job on the last one. The two `reversed` rows carry the ablation that reversed
  them (a keyed `null`, Android template F1 −0.58pp; a keyed decimal, macro +0.014pp by splitting the
  corpora against themselves), so the table can no longer announce a reopen for a reading that has
  already been priced.

- **The structured bracket is closed as a mechanism, and two near-misses are recorded.** The last
  open candidate in the reachability ledger was a bracket whose interior is a structure rather than a
  value. Counting every bracketed token whose placeholder count differs from the annotation's splits
  it into five readings that contradict each other on the same corpus: Mac's file stamp is kept as a
  frame on 62 positions (`1→6`), masked whole on 21 (`8→1`) and split a third way on 21 (`7→6`);
  Hadoop's `[hdfs://host:port]` wants two values on 13 positions while Spark's 77 keep `hdfs://<*>`;
  109 positions have the annotation _inventing_ a placeholder inside the bracket; and the 104
  `1→0` positions are Zookeeper's `(n.leader)`, which the engine masks because `HOSTNAME` reads it as
  a host — tightening that guard to fix 60 positions cost **Proxifier 21.8pp of FTA**. A
  `Class::method:` logger rule was implemented and reverted for the same reason a position count is
  not evidence: 69 positions won and no counterexample, for **FTA +0.006pp against GA −0.0375pp**.

- **Reachability of the lines still lost, and four rules the corpora refuse.** Two zero-token
  measurements that price the remaining gap instead of describing it. `benchmark/reachability.ts`
  reads every wrong line against its own annotation — the same class the token ceiling uses — and
  reports **1,590 of 3,571 wrong lines (44.5%) reachable**, with the cross-tab that matters: **all
  1,978 `shape` lines are outside** the class, **every** `over-mask` (449) and `under-mask` (169)
  line is inside it, and `literal` is 972 of 975. The three exceptions are annotations that invent
  a wildcard (`vibrate=[]` written `vibrate=[<*>]`). `benchmark/annotation-claims.ts` then measures
  the four rules that would close part of that half against the same 32,000 annotations, before any
  of them is written as code: a closer with no opener in its token belongs to the value (**176 won,
  1,722 taken away**), a glued remnant is part of the value (51 / **2,125**), a name with a digit
  index is text (101 / **104** — HPC keeps `ee0` and masks `storage234`), the `::` qualifier is a
  value (193 / **327** — Mac contradicts itself 193 to 287). Both run in the SOTA workflow and
  neither touches the engine: PA 88.8406 / FTA 80.6394 unchanged.

- **A closer with no opener belongs to the value.** Hadoop writes
  `maxContainerCapability: <memory:8192, vCores:32>` on 148 lines and the annotation answers
  `vCores:<*>`. The `>` closes a `<` that lives before the token, so the token owns no opener for it
  and the value run continues through it — keeping it produced `vCores:<*>>`, a template no oracle
  contains and no member line renders back. The rule is a drain-ts `TokenNormalizer`, so it runs
  after masking (where the placeholders are) and before clustering, and `maskedTokens` applies it
  too: the pipeline's view of a line and the tree's cannot disagree. Worth **PA 89.3812% /
  PTA 81.0628% / FTA 80.9818%** from 88.8406 / 80.7250 / 80.6394, Hadoop PA +7.3pp and FTA +4.3pp,
  Mac +1.35 / +1.20, fourteen corpora bit-identical. Ablated in CI as
  `engine-no-closer-absorption` (`benchmark/results/annotation-conventions.*`).
- **Two neighbouring readings refused, with their numbers.** A keyed `null` is a value
  (`ws=null,` → `ws=<*>,`) wins 30 token positions and loses **0.58pp of Android template F1**,
  because a token that is wrong for its cluster costs a whole template rather than a line. A keyed
  decimal is two values (`x=333.0` → `x=<*>.<*>`) wins 200 positions and splits the corpora against
  themselves — Android reads it as two values 199 times of 199, HealthApp as one 17 times of 17 —
  for a macro gain of +0.014pp. Neither is in the code; both are in `docs/evaluation.md`.

- **An empty field is a value.** A `<*>` that ends a keyed token now stands for the _empty_ value
  (`rhost=<*>` admits `rhost=`), the key frame survives a member that reports nothing instead of
  decaying to a bare `<*>`, and the line renders the field the way it spelled it. This closes the
  last line of the 16 published corpora that no template admitted — Linux writes
  `authentication failure; … tty=:0 ruser= rhost=` once in 490 — and takes self-consistency to
  **32,000 lines / 0 failures / 0 unmatched**, with **PA 88.8375 → 88.8406, PTA 80.6702 → 80.7250,
  FTA 80.5855 → 80.6394** and fifteen corpora bit-identical. Switch: `eventSeparation.witnessLiteral`
  (the same reading: a spelling at a position belongs to the line).

- **A list has no length.** Span collapse may absorb at most three tokens per side, and that
  ceiling is a _word_ guard: a span wide enough to reach the next sentence is how `… : <*> <*> <*>`
  was once fused with `… : Permission denied`, at BGL's price of 1.0pp of FTA. A **list** is the
  case the ceiling was never about. HDFS queues blocks for deletion, `to delete blk_1` on one line
  and ninety-nine blocks on another, and the annotation writes `to delete <*>` for both; Drain files
  those lines under three widths (6, 14 and 105 tokens) and a spurious template per width. A span
  that holds nothing but values has no word for the ceiling to protect, so the ceiling does not
  apply — and the value beside the run joins it, because no literal separates them. Worth
  **FTA 80.17 → 80.59, GA 96.35 → 96.36, PA ±0**: HDFS FTA 93.3 → 100.0 with 14 templates against
  an oracle of 14, fifteen corpora bit-identical. Switch: `spanCollapse.unboundedValueRun`;
  ablation system `engine-no-value-run`.

- **Word vocabulary: two closed vocabularies that move together are two pieces of text.**
  Hadoop writes `Task Transitioned from NEW to SCHEDULED` and `TaskAttempt Transitioned from
NEW to UNASSIGNED` in one cluster, and the annotation keeps both words. Every gate in the
  separator refuses a second closed position — two positions with several spellings each
  cannot say which one the event is about _when either can hold a value_ — and a bare word
  cannot be a value. The rule reads the alphabet instead of the count, and three gates keep
  it from becoming a grouping loss: the positions must be in bijection (rendering independent
  ones measured GA −2.5pp), the claim must cover the whole varying part of the shape (a half
  phrase such as `<*> child processes` measured BGL FTA −0.44pp), and a keyed position stays
  `<*>`. Worth **GA 96.03 → 96.35, PA 88.56 → 88.83, FTA 79.67 → 80.17**: Hadoop GA 96.1 →
  99.3 / PA 85.4 → 88.6 / FTA 62.8 → 70.1, Mac GA 81.5 → 83.0, BGL PA 96.1 → 96.7, no corpus
  lower on any metric, wrong lines 3,662 → 3,575. Switch: `eventSeparation.wordVocabulary`;
  ablation system `engine-no-word-vocabulary`.

- **Witnessed literal: a keyed text value survives one dissenting line.** Linux writes
  `authentication failure; … tty=NODEVssh ruser= rhost=218.188.2.4` on 117 lines and the same
  failure with an empty `rhost` once, carrying `tty=:0`. Masking had already drawn the line —
  nothing variable in `tty=NODEVssh`, `0` a number in `tty=:0` — but every floor in event
  separation refused the pair, so all 117 lines lost their literal (5.9pp of that corpus's PA).
  The rule keeps the majority spelling when the field is keyed, the minority is a value skin, and
  the minority does not rival the majority; the outlier renders its own spelling, which is what
  its annotation writes. Worth **PA 88.19 → 88.56, GA 95.66 → 96.03, FTA 79.64 → 79.67**, Linux
  PA 46.4 → 52.3 / GA 75.3 → 81.2, fifteen corpora bit-identical and none lower. Switch:
  `eventSeparation.witnessLiteral`; ablation system `engine-no-witness`.

- **Bracket frame: a `[`…`]` pair every member shares is structure.** Thunderbird names a
  different PCI interrupt link on every line and the annotation keeps the brackets — `[<*>]` —
  but the masking chain reads one line at a time and `LNKA` carries neither a digit nor an
  underscore for `BRACKET_ID` to claim. The cluster's own disagreement is the evidence, and the
  pair says where the value both starts and stops. One-sided punctuation stays refused (a trailing
  `:` or `]` measured −1.0pp FTA on Thunderbird and −1.6pp on Proxifier), and an empty pair is a
  token rather than a frame. Worth **PA 88.46 → 88.56, FTA 79.53 → 79.67**: Thunderbird PA
  92.5 → 93.7 / FTA 64.5 → 66.5, Mac PA +0.4. Switch: `templateEnrichment.bracketFrame`; ablation
  system `engine-no-bracket-frame`.

- **`USER` mask: the name in `for user <name>` is a value.** Three corpora write the phrase —
  Thunderbird 43 lines, Linux 246, OpenSSH 2 — and all three annotate `for user <*>`. Left to the
  cluster, the name is the one token that varies: Drain either wildcards it or event separation
  splits the family into one template per user, which is what Linux does with `cyrus` / `news` /
  `test`. This is the one rule that reads wording rather than syntax, and the lookbehind is the
  whole licence: `user=root` is _not_ masked, because OpenSSH and Linux write it inside
  `authentication failure` and both annotations keep the value. Worth **PA 87.95 → 88.09,
  FTA 78.93 → 79.50**, Thunderbird PA 90.3 → 92.5, OpenSSH FTA 80.8 → 88.5, thirteen corpora
  bit-identical and none lower.

- **`NUMBER_LIST` mask: a `#`-joined run of numbers is one field.** HealthApp writes
  `setTodayTotalDetailSteps=1514038440000##7007##548365##8661##12361##27173954` and annotates one
  `<*>` for the whole field, but the chain produced `<NUM>##<NUM>##…` — six values and five
  literals, a template that can never equal the annotation's. `##` is a list separator, the same
  evidence `MAC` reads from `:` and `UUID` from `-`, so the run is claimed as one value before
  `NUM` can split it. Worth **PA 87.20 → 87.95, FTA 78.85 → 78.93**, HealthApp PA 86.2 → 98.3 /
  FTA 78.7 → 80.0, with fifteen corpora bit-identical and none lower. Two wider versions of the
  same idea — _any_ `key=value` field — were built and rejected on measurement (PA 86.33 and 83.93
  against 87.20): the annotation masks a field by its role, and a masker that runs before the
  corpus is seen cannot read a role. The `=` anchor is load-bearing for the same reason: the spaced
  form `key = 1514…##7007##…` is annotated the opposite way, and dropping the anchor costs 2.67pp
  of HealthApp FTA while gaining nothing.

- **`SEQUENCE` mask: a list of numbered siblings is one value.** Thunderbird names a failed
  resolution with the whole namespace it tried — `an14 an15 … an128`, 123 tokens — and annotates
  one `<*>` for all 34 lines. No token-shaped rule could claim the span: each member is
  `letters+digits`, so `NUM` declines it and every line built its own template. The rule matches
  eight or more members sharing the _same_ prefix (a backreference, so `node3 rack7 slot2` is
  untouched) and replaces the run with one value. The floor of eight is what separates a collection
  from a line that is itself a list: `sda1 sda2 sda3 sda4` is a whole Thunderbird line whose oracle
  keeps every token, and it is the one line the floor pays for. It runs at the head of the chain,
  beside `URI` and `HTTP_TARGET`, because nothing after it can reassemble a span. Worth
  **PA 87.09 → 87.20, PTA 78.15 → 78.84, FTA 78.43 → 78.85**, Thunderbird PA 88.6 → 90.3 /
  FTA 56.6 → 63.1, parsed templates 183 → 152 against an oracle of 149.
- **Sibling vocabulary: a spelling seen twice is not an event.** `removing chargen` against
  `removing daytime` is 0.50-similar, so Drain keeps four clusters and four templates for the one
  event the annotation writes as `removing <*>`. `layers.dataPlane.siblingVocabulary` merges a
  family whose every spelling is a one- or two-line cluster — a spelling with three lines is a group
  the annotation may keep, the first token is the program's name rather than a field, and the merged
  template must keep a literal. Worth **GA 95.61 → 95.66, PA 87.04 → 87.09, FTA 78.03 → 78.43**,
  Zookeeper FTA 82.4 → 86.6, Thunderbird +0.8 / +0.8 / +2.4, fourteen corpora bit-identical and
  none lower. New counters: `stats.siblingFamilies`, `stats.siblingTemplatesMerged`.

### Fixed

- **`parseBatch` now answers like `match()` does.** The batch returned templates captured _before_
  the three stages that rewrite them (event separation, frame completion, span collapse), so a
  group's early members kept the raw data-plane template while its later members saw the completed
  one. Isolated, 568 identical Thunderbird lines split in two — 319 keeping the comma the annotation
  keeps, 249 reporting `synchronized to <*> stratum <NUM>`. Results are now re-read after the stages
  settle, and only when a stage actually wrote something, so the untouched path is unchanged.
- **`logId` counts submitted lines, not internal reads.** Consolidation re-reads every line through
  the same matcher the caller uses, and those reads were consuming ids, so a batch of 6 lines left
  the cursor at 18. The cursor is restored at the end of every batch; a test pins the sequence.

### Added

- **`MAC` mask: a hardware address is one value.** Thunderbird's DHCP family read
  `from <NUM>:1c:<NUM>:e3:ba:c3` because no rule claimed a colon-separated pair run: `NUM` masked
  the all-digit pairs it could reach and left the rest literal, which is a spelling no annotation
  contains. The rule is _at least_ six pairs — BGL writes two concatenated ids as twelve and its
  oracle collapses the whole thing, which an exactly-six rule broke (FTA 0.86pp on that corpus,
  caught by measurement). Worth **PA 86.52 → 86.62, FTA 76.80 → 76.99**, Thunderbird PA +1.55 /
  FTA +2.92, Mac GA +0.80.
- **`BYTE_AMOUNT` mask: digits with the unit glued on.** `NUM` refuses a digit run followed by a
  letter, which is how it tells `an14` from a value, so `phys_ram=64172MB` stayed literal on all 15
  of OpenStack's resource-ledger lines while its annotation writes `phys_ram=<*>`. Byte units only:
  durations keep their suffix in the annotation far more often than they drop it. Worth
  **PA 86.62 → 86.68, FTA 76.99 → 77.24**, OpenStack PA +0.75 / FTA +2.33.
- **`URI` mask: everything after `scheme://` is one value.** Spark writes input splits as
  `hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292` and annotates `hdfs://<*>` on all 75
  lines, while `PATH`, `IP` and `NUM` each claimed a piece. First in the chain because nothing after
  it can put a span that wide back together; a bare address keeps its own reading. Worth
  **PA 86.80 → 87.04, FTA 77.35 → 78.03**, Spark PA +3.80 / FTA +9.09, Hadoop FTA +1.77.
- **A frame admits a member the chain declined to mask.** `chdir(pwd)` is a value the masking chain
  leaves alone, and requiring a marker in every member refused the pair, so BGL's
  `LOGIN chdir(<*>)` collapsed to `LOGIN <*>` — text the annotation keeps, dropped from 18 lines.
  The middle must be non-empty and not a bare placeholder word, so `<init>` stays literal text.
  Worth **PA 86.68 → 86.80, FTA 77.24 → 77.35**, BGL PA +1.95 / FTA +1.72.
- **`MAC` and `URI` join the placeholder lexicon**, so a template that carries them compiles to a
  wildcard instead of demanding the characters `<MAC>` from a line that holds an address.

- **Measured quantities: a number and a unit are one value when the unit varies.**
  Spark writes `(estimated size 5.2 KB, free 5.2 KB)` and `(… 93.0 B, …)` in one cluster, and the
  annotation covers both tokens with one wildcard while keeping the comma —
  `(estimated size <*>, free <*>)`. No fixed-width template can say that, so the 149 lines were
  wrong on parsing accuracy and their storage field was mixed into one group. The licence is the
  variation itself: a unit every member spells the same way is a literal the event keeps (OpenStack
  writes `memory <*> MB` on 168 lines and no cluster of it spells a unit two ways), while a unit
  that drifts cannot be text the event keeps, so the field is `number + unit`. Once one quantity in
  a cluster drifts, its sibling quantity is read the same way. Ablation
  (`--systems engine,engine-no-units`): **PA 86.06 → 86.52, GA 95.09 → 95.56, FTA 76.48 → 76.80**;
  Spark **PA 88.1 → 95.5, GA 92.0 → 99.5, FTA 61.5 → 66.7**, fifteen corpora bit-identical.
- **Framed runs: a run placeholder may carry the punctuation of the token it absorbed.** `<+>,`
  stands for a span whose last character is a comma, so a template _narrower_ than its line still
  reads its line back and renders the annotation's own `<*>,`. `RunTemplate` compiles the frame into
  the token matcher; `runFrameOf()`, `hasRunToken()` and `countRunTokens()` recognise it, and a
  malformed `<*<+>>` is still literal text rather than a run with `<*` in front of it.
- **`broadcast_…` joins the `COMPOSITE_ID` kinds.** Spark names a block `broadcast_9_piece0` and the
  annotation collapses the whole token 74 times out of 74, as it does for `rdd_…` and `task_…`.
  Without the kind the masker leaves `broadcast_<NUM>_piece0`, which no annotation contains, and the
  block lands in a different cluster from the `rdd_…` spelling of the same event. On its own the
  entry _costs_ 1.8pp of grouping — it merges two events into one cluster — and it is only a gain
  beside the quantity rule: the two are a precondition pair, recorded as such.
- **`measuredUnits`** — the quantity licence is a switch, so its ablation stays reproducible from the
  CLI.
- **Structural literals: a rare spelling is a vocabulary when another event already keeps it.**
  Event separation separates a closed vocabulary of unmasked literals, and it required three
  sightings per spelling. Proxifier is the case that rule gets wrong: 946 of its 954 `open through
proxy` lines form one cluster whose last token is `HTTPS`, the other 8 carry an **IP** target
  instead of a hostname and land in a second cluster that also holds the corpus's only two `SOCKS5`
  lines — which wildcards the protocol for all ten, so the 954-line group is never credited and the
  corpus scores 51.2% grouping. The floor is now waived, down to two sightings, when the majority
  spelling is a literal that some _other_ cluster's template keeps at the same position: the log has
  already declared that token structural text, and the floor exists only to guess at exactly that.
  Lowering the floor for every position was measured first and rejected — it separates OpenSSH's
  `Failed password for root|uucp|ftp` at the user position and costs that corpus 18.8pp of GA.
  Ablation (`--systems engine,engine-strict-minority`): **GA 91.7 → 94.8, FTA 75.3 → 76.3**, no corpus
  lower on GA, Proxifier **GA 51.2 → 99.0**, PA 52.0 → 52.5, FTA 66.7 → 77.8.
- **Adjacent outliers: a single sighting is a second event when its text contains the majority's.**
  An outlier used to be admissible only when no spelling carried a placeholder, which refused Linux's
  `session opened for user root by LOGIN(uid=0)` — one line among 122 `by (uid=0)` — and left it
  unreadable by the template it belongs to. The two spellings' literal skeletons decide it now: a
  skeleton that _contains_ the other (`LOGIN(uid=<NUM>)` ⊃ `(uid=<NUM>)`, `rhost=` ⊂ `rhost=<IP>`)
  is a sub-typed event. Two unrelated literals are a value the annotation masks, and accepting them
  was measured: HPC's component name, spelled `"alt0"` eleven times and `"SCSI-WWID:01000010:6005-…"`
  once, cost 0.7pp of PA. Ablation (`--systems engine,engine-strict-outlier`): **GA 94.8 → 95.2,
  FTA 76.3 → 76.4**, Linux **GA 69.2 → 75.3**, and the self-consistency gate goes from 2 unreadable
  lines to 1.
- **`eventSeparation.minority` / `alternativeText` / `structuralLiteral`** — the two rules and the
  floor are configuration, so the ablations above stay reproducible from the CLI instead of becoming
  folklore.
- **`templating/TemplateFrame.literalSkeleton()`** — a token with its filled placeholders normalised
  to one marker, which is how two spellings are compared for "same text, two maskings" against
  "different text". Used by the outlier rule and unit-tested on the four cases that matter.
- **`templating/SpanCollapse.ts` — one event, several rendered widths, one template.** Drain groups
  by similarity over a fixed-width token vector, so a field the annotation writes as one greedy
  wildcard becomes one cluster per width: Proxifier is 947 of 2,000 lines in nine clusters, and
  grouping accuracy reads the partition, so the defect is 3.9% on that corpus. The stage finds those
  families, derives one template for each, and aliases them onto one event. Merging is licensed by
  four gates that all had to be paid for — `≥3` shared tokens, no **word** added or removed on
  either side (BGL −1.0pp FTA), the same literal frame for a same-width swap (`<*>:<*>` against
  `<*>`, Proxifier −0.9pp PA), and a family of `≥3` clusters (Linux −1.4pp FTA) — and a cluster the
  licence cannot reach is still _adopted_ when every line it holds is admitted by the template the
  family built. Measured as an ablation against the same engine with the stage off, over 16 corpora:
  **GA 88.7% → 91.7%, FGA 86.2% → 87.8%, FTA 73.9% → 75.3%, PA unchanged**, fifteen corpora exactly
  unchanged and Proxifier **GA 3.9% → 51.2%, FTA 44.4% → 66.7%**. `benchmark/systems.ts` gains an
  `engine-no-collapse` system so the number stays reproducible. Deterministic, zero tokens.
- **`<+>`, the run placeholder** — a wildcard over a contiguous run of tokens (`0 bytes sent,` and
  `1,024 bytes (1 KB) sent,` are the same field). It renders as `<*>` (the annotation has no notation
  for a span, and scoring reads the abstract form), compiles to `\S+` in the lexicon so every
  regex-based gate _under_-reads it — a gate that under-reads refuses a write it could have made,
  which is the safe direction — and admits **zero** tokens, because the reference width is the
  cluster that named the event: a run that demanded one token refused the 230 lines of the narrowest
  rendering and left grouping at 3.9%. Matching is a memoised partition search, not
  `\S+(?:\s+\S+)*`, because this project has already paid once for catastrophic backtracking.
- **`TemplateRegistry` grows a run lane** — a run template is narrower than its lines, so the token
  count that keys a lookup bucket is not the count the template carries; run entries are filed
  outside the buckets, tried first, and only ever strict (each typed placeholder is validated
  against the token it covers). `forget(clusterId)` drops a cluster's template when the pipeline
  rewrites an event, so a merged cluster cannot keep answering with the split it had before.
- **`stats.spansCollapsed` / `stats.spanFamilies`** — how many clusters were folded into a collapsed
  event, and how many events they were folded into. Zero when the stage has nothing to do, which is
  15 of 16 corpora.
- **`evaluation/tokenCeiling.ts` — the ceiling an annotation sets, as a number.** A line is
  _feasible_ when the template can be laid over the line's own tokens without inventing or dropping
  text; the module reports the fraction that is, in two classes — a wildcard that replaces one token,
  and one that may also collapse a run. Measured over 16 corpora: macro `PA` 86.0% against a `token`
  ceiling of 90.1% and a `run` ceiling of 98.1%. The first gap is typing still owed; the second is a
  collapse mechanism the annotations use and this engine does not. `benchmark/token-ceiling.ts`
  publishes the per-corpus table, and it corrects this project's own earlier claim that Proxifier and
  Linux were annotations no line-preserving parser could satisfy — they were ceilings for a class the
  engine is not in.
- **`DrainResult.widened`** — the cluster's template changed to admit this line (`drain-ts`'s
  `cluster_template_changed`). Distinct from `kind`, because a widened cluster is still a match
  and a structural index built from the previous template is stale.
- **`ParseSource` gains `shape-recall`** — a template in the data plane itself admitted the line
  at a position the data-plane matcher could not read.
- **One dissenting line is not evidence.** Drain generalizes a position as soon as a new line
  differs there, so a single line out of 609 replaced a literal the other 608 shared with `<*>`
  — and the cluster then described two events, which costs grouping as well as parsing. Separation
  now admits a position whose only alternative spelling is one line, provided the literal is
  placeholder-free (a token carrying `<IP>` is a value, not structure) and each of the other
  spellings repeats. Measured: **Windows GA 69.5% → 99.9%, PA 68.1% → 98.6%**, macro GA
  86.4% → 88.7%, PA 83.5% → 85.8%, no corpus lower. The guard is the whole difference from the
  dominant-literal variant refused in the previous release (OpenSSH −19.1pp then, +6.4pp now).
- **One closed vocabulary beside an open one is still a discriminator.** `Failed <method> for
invalid user <name>` carries a two-word vocabulary at the method and 52 spellings at the name;
  refusing the pair because _two_ positions vary cost all 127 lines their literal. A position that
  is the only closed vocabulary among open ones now separates: **OpenSSH PA 92.8% → 99.2%, GA
  92.7% → 99.6%**.
- **A subsystem id keeps its vendor namespace.** `com.apple.icloud.fmfd.heartbeat:` is
  `com.apple.` plus a lower-case entity, and the hostname rule used to claim the whole token.
  `LOGGER` frames it, while a capitalised entity stays with `NAMESPACE` and a bare one with
  `HOSTNAME`. Measured: **Mac PA 61.1% → 64.3%**, macro PA 85.8% → 86.0%, no other corpus matches
  the rule.
- **A bundle id keeps its vendor namespace.** `com.apple.Safari.SafeBrowsing.Update` is
  `com.apple.` plus a value, and the chain masked the whole token, so 131 Mac lines lost the
  literal their annotation keeps. `NAMESPACE` frames the suffix — a `com.<vendor>.` prefix
  survives, a dotted entity does not. Case decides what the token is (a Java package path is
  lower-case in its third label), and the entity must carry two labels because a three-label
  token is the whole value in this corpus. Measured: **Mac PA 55.9% → 60.9%**, GA and FTA flat,
  **macro PA 83.15% → 83.47%**, no corpus lower.
- **A composite identifier is one value.** `COMPOSITE_ID` collapses a scheduler entity id —
  `attempt_1635735334421_0001_m_000000_0`, `container_…`, `application_…`, `task_…`, `rdd_…` — that
  the numeric rules used to split into four placeholders (`attempt_<NUM>_<NUM>_m_<NUM>_<NUM>`).
  Across the 16 corpora the oracle collapses the whole token 805 times out of 806. Measured:
  **PA 80.2% → 82.5%, FTA 71.3% → 73.4%**, Hadoop PA 66.4% → 85.2%, Spark PA 70.0% → 88.1%, no
  corpus lower.
- **A comma-joined run of addresses is one address.** `10.11.21.132,10.11.10.1` is written by a
  proxy as one field and annotated as one `<*>`, but masking each address separately produced
  `<IP>,<IP>` — two placeholders for one value, and two spellings of the same event that could never
  agree. Because they differ in one token, Drain merged them anyway and kept the pair's shape. The
  `IP` rule now reads the run as one value. Measured: **PA 82.5% → 83.2%, GA 83.5% → 86.4%**, OpenStack
  GA 53.4% → 100.0% and PA 87.0% → 97.4% on 208 lines, no corpus lower.
- **Event separation: one wildcard, several events.** A cluster is built by similarity, so
  statements that differ in one token out of nine land in the same cluster and the differing
  literal is wildcarded — `"GET`, `"POST` and `"DELETE` request families became one template.
  `pipeline.consolidate()` (called by `parseBatch`) finds a position that is the only one varying,
  whose values are unmasked literals, each repeated at least three times, in a vocabulary of at
  most eight, and whose preceding token is not a key (`EventType:`), and then restores each line's
  own literal. Measured over 16 Loghub-2.0 corpora: **PA 74.4% → 78.1%, FTA 69.0% → 71.1%**, GA
  82.1% → 83.5%, OpenStack FTA 67.5% → 92.0%, no corpus lower. Kept out of the streaming path, and
  switchable with `layers.dataPlane.eventSeparation.enabled`.
- **A key frame no longer drops the literal that closes its value.** `keyFrame()` returned
  `key<*>` and threw away everything after the value, so a widened token came back shorter
  than the token it replaced: `(uid=<NUM>)` became `(uid=<*>` (122 Linux lines), and
  `rhost=<IP>.dynamic-<HOSTNAME>` became `<*>` (384 OpenSSH lines). A remainder that carries
  another placeholder is a value with internal structure, so the frame is the key alone.
  Measured: **PA 79.8% → 80.2%**, Linux PA 40.2% → 46.3%, FTA and GA flat, no corpus lower.
- **A reasoning endpoint is now a tested contract.** `tests/contract/reasoningEndpoint.test.ts`
  runs the real provider against a real HTTP endpoint that refuses `response_format`, returns
  `reasoning_content` and truncates at `finish_reason: "length"`. It found three defects in the
  text fallback: a brace in trailing prose broke the JSON match, a truncated answer was adopted
  as a template at 0.5 confidence, and an envelope without a `template` field was adopted as its
  own JSON text. Refusals are now remembered per provider instance (one prompt per batch instead
  of two on endpoints without structured output), transient failures are not, and
  `maxOutputTokens` is configurable so reasoning cannot crowd out the answer.
- **A trailing list separator is structure, not part of the value.** Drain widens a whole token, so
  a token that carries a delimiter loses it: Windows has a 558-line family whose package identity
  differs on every line and whose comma does not, and the annotation keeps that comma. The frame
  rule now keeps the longest run of trailing `,`/`;` that every observation shares, trimming the run
  from the left while it still touches a placeholder — the `>` closing `<IP>` belongs to the marker,
  the comma after it belongs to the event. Measured: **PA 78.1% → 79.8%, FTA 71.1% → 71.3%**, FGA
  84.7% → 85.0%, GA flat, Windows PA 40.2% → 68.1%, BGL 94.0% → 94.2%, no corpus lower in any
  metric. Admitting `:` and the closing brackets was measured and rejected (Thunderbird −1.1pp GA,
  Proxifier −1.6pp FTA).
- **`HTTP_TARGET` masking rule.** A quoted request target and its protocol are one value in the
  annotation (`<*> "GET <*>" status: …`), while a whitespace tokenizer sees three. The rule masks
  the span and leaves the method literal via a zero-width lookbehind; it runs before `PATH`, which
  would otherwise consume the target. On its own it moves nothing (a cluster still wildcards the
  method); with event separation it is what makes the OpenStack request family score.

### Changed

- **`@agentix-e/drain-ts` 1.1.2** (from 1.1.1). The release unifies the template miner's two
  parameter-extraction caches into one entry and teaches `ClusterMergeStrategy` that a position-wise
  strategy requires equal-length templates, so the merge pass stops evaluating pairs it must reject.
  No clustering behaviour changed: every published number in this file reproduced exactly after the
  bump.

### Fixed

- **`TemplateRegex` can read a run template.** The self-consistency gate failed on exactly the
  947 Proxifier lines span collapse had just grouped: each was a member of
  `<*>:<*> close, <*> bytes <+> sent, …` and the engine's own matcher denied all 947, because a run
  placeholder is a span and compiled as `\S+` it demands exactly one token. Membership for a run
  template now goes through `RunTemplate.matches` from `matchStrict`, `matchLoose` and `matchTier`
  alike — a run has no looser reading, since every placeholder it carries is validated against the
  token it covers. `escapeRegExp` moved to `templating/escape.ts` (re-exported from
  `TemplateRegex`) so the two compilers depend on the escaper instead of on each other. Gate result
  over 16 corpora: **0 failures, 2 unmatched**, score unchanged.
- **`match()` and `parse()` now agree on every line either of them recognises.** `match()`
  returned `null` for 33 of 32,000 Loghub-2.0 lines that `parse()` had just templated (31
  Android, 2 Linux): the data plane's matcher counts a wildcard position as a parameter only
  when the token is exactly `<*>`, so a template token that carries a placeholder inside it
  (`<*>,`, `tag="<*>"`) is compared as literal text with the value and the cluster refuses the
  very lines that widened it. `pipeline/ShapeMemory.ts` answers structurally — same token
  count, same literals, the template's own placeholder types — preferring the most specific
  candidate and breaking ties by creation order. Unmatched 33 → 2 with **GA 88.7% / PA 86.0% /
  FTA 73.9% unchanged**: `match()` became consistent with `parse()` without a metric moving.
- **A template memory that could not recall a template it held.** The registry filed a template
  under its first token unless the whole token was a placeholder, so `release:lock=<NUM>,` was
  stored under a key no line ever asks for — a line's first token there is the value. The key is
  a bound on work, not a claim about the literal, and now widens to the wildcard when the token
  carries a placeholder.
- **A partial `drain` config no longer discards the layer defaults.** `new LogParserPipeline({
drain: { simTh: 0.7 } })` used to _replace_ `layers.dataPlane.drain`, losing `extendedMasking`
  silently: the caller received the unwrapped drain-ts chain, a materially weaker parser than the
  documented default, and no benchmark could see it because the harness always passes every field.
  The explicit object is now applied field by field over the layer config.

- **A model answer may widen a template, never narrow it.** Adoption checked only
  coverage — every recorded member had to match the answer — and a _more specific_
  template satisfies that trivially, because it still matches the members it was
  derived from. The first hybrid readback answered with
  `BLOCK* ask <*>:50010 to delete blk_<NUM> …` where the template in force was
  `BLOCK* ask <*>:<*> to delete <*> …`, passed every gate, and cost **73.9pp of FTA on
  HDFS** (93.3% → 19.4%). Adoption now also requires the answer to be at least as
  general as the template it replaces, per position and per embedded placeholder;
  `isWidening` and `isAtLeastAsGeneralToken` are exported. Frame completion keeps its
  exemption, written at the call site: its narrowing is derived from the members' own
  tokens rather than from a sample. Verified by an identity adjudicator — a provider
  that returns the template in force unchanged — which is now a no-op on 2,000 HDFS
  lines, and by a pipeline test that pins the refusal.

### Added

- **`HYPHEN_HOST` masking rule.** A node name with no domain — `msra-sa-41`,
  `mesos-slave-07`, `kafka-broker-3` — stayed literal because `HOSTNAME` requires a dot, and a
  literal that differs per line forces a template per host. The rule fires only on a token whose
  last hyphen segment is numeric and only in an address position (`/` or `:`); each guard was
  measured by removing it: any digit-bearing token before `/` or `:` cost BGL −5.8pp and Mac
  −3.1pp, dropping the address lookahead cost HPC −2.1pp, dropping the `/` left boundary cost
  Zookeeper −4.0pp. Result over 16 Loghub-2.0 corpora: **PA 72.4% → 74.4%**, FTA 68.8% → 69.0%,
  GA unchanged, Hadoop PA 35.3% → 66.4%, no corpus lower — 623 lines move out of the `literal`
  error bucket.
- **Frame completion (`layers.dataPlane.templateEnrichment`, on by default).** When Drain wildcards
  a token it discards the literal text wrapped around it, so `rhost=<IP>` and `rhost=<HOSTNAME>`
  both became `<*>`. The pipeline now puts back the frame every recorded member agrees on —
  `rhost=<*>`, `<*>,`, `(<*>)` — and refuses one the evidence does not support. Deterministic, zero
  tokens, and gated exactly like a model answer: the proposal must still account for every member
  and must not become compatible with a sibling event. Measured over 16 Loghub-2.0 corpora:
  PA 63.8% → 67.4%, FTA 68.1% → 68.2%, GA unchanged, no corpus lower. Counters:
  `stats.frameEnriched` / `stats.frameRefused`.
- **`BRACKET_ID` masking rule.** An identifier inside square brackets is masked with zero-width
  boundaries, so `[Thunderbird_A8]` becomes `[<BRACKET_ID>]` and abstracts to `[<*>]`: the brackets
  survive as the literal text the event keeps, and the value does not. Level tags (`[ERROR]`,
  `[WARN]`) carry neither a digit nor an underscore and stay literal. Measured: Thunderbird PA
  16.8% → 57.9%, Hadoop 18.9% → 35.3%, macro PA +3.6pp, no corpus lower.
- **`DrainDataPlane.maskedTokens` / `templateOf` / `clusterSize` / `shapes`**, so a caller can reason
  about the values a cluster actually observed instead of the raw line.
- **One placeholder vocabulary, derived from the masking chain.** `PlaceholderLexicon` names every
  placeholder the system can emit (`NUM`, `IP`, `BLOCK_ID`, `HEX`, `HOSTNAME`, `PATH`, `UUID`,
  `EMAIL`, `HOST_PORT`, `SYSLOG_NUM`, `TIMESTAMP`, `URL`, `*`) and is the single source of truth for
  abstraction, compilation and the write gates. A custom chain extends it without code changes:
  `new MaskingInstruction(..., 'ORDER_ID')` is enough. Anything outside the vocabulary is literal
  text, so `at Thread.run(<init>)` and `node-160 <ok>` keep their identity.
- **One template compiler.** `TemplateRegex` is now the only template→regex compiler;
  `PostProcessor.compile` delegates to it. `TemplateRegex` gained an optional `TemplateRegexOptions`
  with the lexicon, `toAbstractTemplate` gained `AbstractTemplateOptions`, `PostProcessor.correct`
  gained `PostProcessorOptions` (`lexicon`, `variableStrings`), and `TemplateRegistry` accepts
  `lexicon` / `tokenize` / `normalize`.
- **`pipeline.placeholderLexicon`**, so callers that implement their own gate compare templates the
  way the pipeline does.

### Fixed

- **A placeholder could be born inside a placeholder.** Proxifier writes `lifetime <1 sec`; `NUM`'s
  left boundary accepted `<`, so the digit was masked _inside_ the comparison and the line came out
  as `lifetime <<NUM> sec` — a malformed token no template compiler can match. The boundary now
  refuses `<`, `<1` stays a token, and the cluster wildcards it to `<*>` exactly as the annotation
  does. Zero effect on the published score; the token is simply no longer broken.
- **Param binning is on by default.** drain-ts ships it off for Drain3 compatibility; measured over
  16 corpora it is worth +0.7pp macro FTA (Proxifier +7.4, OpenStack −0.9), so the default follows
  the measurement rather than the upstream default.
- **A cluster could refuse its own template.** The write gates compiled templates with a seven-name
  vocabulary that omitted `BLOCK_ID` and `HEX`, required a placeholder to be a whole token, and
  anchored on single spaces. A template the engine produced therefore failed
  `selectAdoptionTargets` for 27.2% of clusters on the 14 public Loghub-2.0 corpora — HDFS 16 of 16 —
  and every model answer for those clusters was discarded by the same gate. With one vocabulary and
  one compiler the rate is 14.6%, 148 clusters recovered, and the remainder are templates that kept
  a literal from their first line (a clustering property, not a grammar one).
- **Template memory compared text the templates were never built from.** `TemplateRegistry` matched
  raw lines while templates live in masked, preprocessed space, and keyed its buckets by a
  whitespace token count. With a `preprocessor` or `drainExtraDelimiters` every lookup missed, so
  the cache was a cache in name only. The registry now takes the data plane's `normalize` and
  `tokenize`, and the pipeline passes both.
- **Three injected collaborators did nothing.** `adapter`, `tokenizer` and `classifier` were
  accepted by the constructor and never read; `tokenization.languageDetection` was documented as on
  while no code consulted it. They now form an explicit chain (`adapter → tokenizer → preprocessor`
  → masking), parameters carry a `type` when a classifier is present, and the tokenization layer
  builds the language-aware tokenizer. Defaults are unchanged, so published numbers are unchanged.
- **Abstraction no longer rewrites literals.** `toAbstractTemplate` collapsed _any_ `<Name>` to
  `<*>`, turning `at Thread.run(<init>)` into `at Thread.run(<*>)` and merging two stack frames into
  one event. It now collapses only known names. HPC scores honestly as a result: macro FTA 67.5% →
  **67.4%**, all of it on one corpus, because a literal `<ok>` no longer masks a real mismatch.

### Fixed

- **`PATH` runs before `IP`, so a slashed address stays one token.** `PATH` is the only rule
  that can claim a token beginning with `/`, and running `IP` first split
  `/10.251.31.132:50010` into a dangling `/` plus `<IP>:<NUM>` — a shape no Loghub oracle
  contains. Measured over 16 corpora: macro FTA 60.6% → **64.8%**, PA 55.2% → **60.4%**, GA
  unchanged at 81.7%; HDFS 53.3% → **93.3%**, Zookeeper 62.7% → **82.4%**, no corpus lower.
  The reorder also satisfies both HDFS address forms at once (`from <*>` for a bare path,
  `src: <*>:<*>` for path plus port) because the port stays a separate token.
- **The parsing-accuracy loss is now attributable.** `benchmark/pa-diagnosis.ts` (backed by
  `diagnoseCorpus` in the core package) scores through `computeTemplateMetrics` and then
  explains the wrong lines as `shape`, `over-mask`, `under-mask` or `literal`. It runs in the
  zero-token CI stage, so the next change is chosen from the dominant cause instead of from a
  guess: on the current baseline `over-mask` accounts for 41.6% of the 12,657 wrong lines.
- **`masking-ablation.ts` measures order, not just presence.** The old chain is kept as a
  variant (`order:ip-before-path`), so the value of the reorder (3.3pp in that harness) stays
  reproducible rather than becoming folklore.
- **The chart footnote is wrapped instead of clipped.** A caption whose job is to state what the
  chart omits was being cut off at the right edge; the canvas now grows to fit it, and the plot
  area is sized from the base height so a wrapped caption cannot drag the tick labels onto the
  axis title.
- **LILAC's URL was dead** (`github.com/LogAIBox/LILAC` → `github.com/logpai/LILAC`), and the two
  systems without a maintained public repository now cite their papers.
- **A template rewrite is now licensed twice before it is installed.** The hybrid scored 61.3% macro
  FTA against a deterministic **64.8%** on the same 16 corpora, and HDFS fell 93.3% → 32.3%. Three write
  paths replaced templates the data plane had already committed to:
  `TemplateRegistry.decide` returned the pointwise union of two templates (every disagreeing position
  widened to `<*>`) and the pipeline installed it; `collidesWithEvent` treated an _identical_ shape as no
  collision, so review could give one cluster the exact template another held; and review checked the
  model's coverage of three sampled lines rather than the cluster's recorded members.
  A rewrite is still allowed — recovering `user root` → `user <*>` is the point of the layer — but it
  must now account for every cluster it is written into (whole-template match against recorded members)
  and must not become compatible with an event outside the merge. Refusals are free; a wrong write costs
  an event. `stats.reviewUnsupported` and `stats.reviewCollisions` count the two gates separately.
- **`<NUM>` reconciles with `85` to `<NUM>`, not to `<*>`.** Merging no longer flattens a typed
  placeholder to the broadest one, so a refinement keeps the type it was given.
- **`DECIMAL` runs before `NUM`, so `3.14` is one placeholder.** An integer rule that fires first
  splits a float into `<NUM>.<NUM>` — three tokens where the event has one — and one event then
  produces a new template per value. Measured over 16 corpora: macro FTA 64.8% → **67.5%**, PA
  60.4% → **63.3%**; Spark +8.4pp, OpenStack +15.2pp, Mac +10.9pp, Linux +6.0pp. Android (−1.4pp)
  and Windows (−2.0pp) annotate a float as `<*>.<*>`, i.e. their guidelines keep the point as
  literal text; the rule follows the log rather than those two annotations, because a float that
  varies between lines is a variable in any product reading.
  The rule had to be placed _after_ `IP` and `PATH`: at the head of the chain it matched the first
  two octets of an address and cost HDFS 9.4pp, which is how the ordering defect was noticed.

### Added

- **Published baselines are in the leaderboard and the cost chart.** AEL, Drain, UniParser, LogPPT
  and LILAC as published on the same Loghub-2k corpora (numbers from LILAC's Table 3, which
  reproduces loghub-2.0's `effectiveness_results.csv` row for row), each with its source and with
  `tokensPerThousandLines: null` — the papers report queries, not tokens, and a guess is worse
  than a gap. The leaderboard now always renders a gap-to-SOTA table against LILAC
  (GA −10.7 / PA −23.3 / FTA −17.1pp on the 14 corpora both cover).
- **`docs/assets/accuracy-cost.svg`** is generated by the benchmark and referenced from
  `docs/evaluation.md`, so the picture and the tables share one source.

### Changed

- **The default similarity threshold is the measured one (0.7, was 0.4).** Swept over 16
  Loghub-2.0 corpora with the conformant metrics: 0.4 → 61.8, 0.5 → 61.9, 0.6 → 63.0,
  0.7 → **64.8**, 0.75 → 64.7, 0.8 → 65.2, 0.85 → 63.1. 0.8 measures 0.4pp higher and sits on
  a cliff (OpenSSH 60.0 → 21.8 at 0.85), so the default takes the flat gain. Numbers are the
  post-`PATH`-order baseline: GA 81.7 / PA 60.4 / FTA 64.8 at zero tokens.
- **`extendedMasking` is on by default.** Every published number was produced with the
  enhanced chain while the shipped default was the basic one — worth 20.9pp of macro FTA
  (43.9% → 64.8%) after the masking-order fix, 35.3pp before it.
  With the basic chain a template containing `host:port` split into three clusters,
  because the port was masked before the hostname rule could see the whole address.
- **A model answer is adopted per cluster, not per partition.** A partition is a
  similarity guess; writing one answer into all of its clusters asserted an identity the
  evidence never supported, and measured −14.4pp on HDFS. A cluster now adopts the answer
  only when every member the pipeline recorded is explained by it, so a wrong merge can
  fail to help but cannot destroy an event Drain got right. `stats.adoptedClusters` and
  `stats.refusedClusters` report the decision.

- **`dataPlane.drain.maskingInstructions` actually applies.** The field did not exist on
  `DrainDataPlaneConfig`, so a caller's curated chain was silently dropped and the preset
  ran instead. It now takes precedence over `extendedMasking` and `disableMasking`, and an
  empty array means "no masking" without asserting intent twice.
- **`SYSLOG_NUM` removed from the extended chain.** A per-rule ablation over 16 corpora
  shows the rule only ever cost accuracy: removing it raised HDFS FTA 46.7% → 53.3% and
  BGL 72.5% → 73.4%, and lowered nothing. `NUM` already masks the digits while keeping the
  underscore literal, which is the shape the oracle templates carry. The instruction stays
  exported for callers that want it. Macro baseline moves to GA 78.4 / PA 52.2 / FTA 59.0
  at zero tokens, with two corpora up and none down.
- **Self-reflection is packed.** `groups × rounds` calls became
  `ceil(failing / maxGroupsPerCall)` per round, and an answer that carries fewer
  placeholders than the current template is now refused — the same monotonicity gate that
  review already had.
- **Template review replaces the regex refiner.** `SynLogTemplateRefiner` and
  `LogParserPipeline.refineTemplates()` are removed. Measured over all 16 Loghub-2.0
  corpora the stage changed nothing with its own guard enabled and lost 6.8pp of macro
  PA with the guard disabled, because it re-parsed _unmasked_ text with an unordered
  pattern set and widened literal prefixes (`core.<NUM>` became `<*>`).
  `flush()` now reviews converged clusters with the model instead: the current template
  travels with each group, every answer is validated against the cluster's own members,
  and an answer may only generalise — a review pass can leave accuracy unchanged but
  cannot lower it.
- **Batched extraction carries the current template.** `extractTemplateBatches` takes an
  optional `{ currentTemplates }`, which turns extraction into adjudication and keeps the
  single-group shortcut from dropping the hint.
- **Benchmark stages are explicit.** The paid stage runs on `workflow_dispatch` with
  `run_llm: true`; pushes and pull requests run the zero-token stage only.

### Fixed

- **A compiled template regex is refcounted.** Two clusters can hold the same template;
  replacing one deleted the regex the other still needed, and the next lookup threw
  `Cannot read properties of undefined (reading 'matchStrict')`.
- **The WV post-processing rule no longer corrupts adjacent placeholders.** Its word class
  matched the `*>` of a preceding placeholder, rewriting `<*><*>` into `<` + `<*>`, a
  template that matches nothing. LogBatcher's DV rule is deleted with it: unreachable once
  WV consumes `delim<*>`.
- `pnpm audit` 102 advisories → 0. `natural` and `kuromoji` were declared and never
  imported; `nodejieba` was declared and unusable whenever its native build was skipped,
  and it dragged in `node-pre-gyp → tar/glob/rimraf`.
- `ChineseTokenizer.getBackend()` reported `native` whenever `require('nodejieba')`
  succeeded, which is the case even when the compiled binding is missing. Availability is
  now decided by performing a segmentation.

### Added

- `controlPlaneLayers`, `DEFAULT_TUNING` and `FULL_SWITCHES` — the control-plane
  configuration the benchmark runs is now a pure, tested function instead of object
  literals inside the runner, so "the knob did not matter" can be distinguished from
  "the knob was never applied".
- Four tuning sweeps in the benchmark (`epsilon` 0.3 and 0.7, three samples per group,
  sixteen groups per call) so the defaults are defended against their neighbours.
- `benchmark/masking-ablation.ts` — removes one masking rule at a time and re-scores all
  16 corpora, so every rule in the chain is justified by measurement rather than by
  intuition. Numbers in `docs/` and this file come from it.
- `renderAccuracyCostChart` — accuracy against token cost as a self-contained SVG, with
  undisclosed cost kept in a separate gutter instead of being guessed.

## [1.0.0] — 2026-08-04

### First Stable Release

log-parser is production-ready after 23 commits of rigorous audit,
architecture hardening, competitive benchmarking, and comprehensive testing.

### Benchmark Highlights (LogHub-2k, 16/16)

> **Superseded.** These numbers came from an evaluator that tolerated partial group
> overlaps and constructed FTA from PTA. Conformant TA-Eval-Rep metrics report GA 78.4% /
> PA 51.8% / FTA 58.6% for the same systems. Kept for provenance only.

### Coverage

- **5/7 packages at 100% all-4D** (node, webllm, cli, server, llm)
- **26/28 dimensions >=95%**
- **654 tests**, zero regressions

### LLM Architecture

- DI-driven ILLMProvider: swap LLM without touching framework
- Zero hard-lock: OpenAI, Ollama, DeepSeek, Anthropic, custom
- Benchmark LLM config externalized via env vars

### Infrastructure

- GitHub Release workflow with OIDC + npm provenance
- Benchmark Report -> GitHub Pages
- CI: build, typecheck, lint, format, test:coverage
- OTel tracing + Prometheus /metrics

---

## [Unreleased] — Pre-1.0.0

### Added

- **Template review** wired into `LogParserPipeline.flush()`: a model adjudicates the
  literals of converged clusters, validated against the cluster's own members
- **ModelRouter** auto-created when `localLlmProvider` + `remoteLlmProvider` provided to `LogParserPipelineConfig`
- **OTel instrumentation** in server: `instrumentPipeline()` wraps every `parse()` call with spans
- **GET /api/v1/metrics** — Prometheus-compatible metrics endpoint (log_parser_logs_total, drain_hits, llm_calls, etc.)
- **DeepSeek LLM E2E integration test** (`deepseek-e2e.test.ts`) — `runIf(hasApiKey)` pattern

### Changed

- **README**: replaced aspirational benchmark numbers with verified LogHub-2k data (16/16 datasets, GA 0.990, PTA 0.825/0.829)
- **White paper v3.2.0**: clear "npm library, not ops platform" positioning; removed all false claims (gRPC, Helm, K8s, 60/60 score)
- **Technical design doc**: removed unimplemented features (ClusterPipeline, gRPC API); updated architecture diagram
- **Benchmark**: added Path B evaluation via `LogParserPipeline.parseBatch()` alongside raw TemplateMiner Path A
- **Benchmark LLM config**: fully externalized via `LOG_PARSER_BENCH_LLM_URL/MODEL/API_KEY` env vars; no DeepSeek lock-in
- **Server**: `createServer()` uses `process.once()` for SIGTERM/SIGINT (fixed MaxListeners leak at 21+ accumulated handlers)
- **Benchmark DATASETS**: fixed 3 duplicate `skipRefinement` properties (Hadoop, HPC, HealthApp)

### Coverage

- **5/7 packages at 100% all-4D**: node, webllm, cli, server, llm
- **26/28 dimensions ≥95%** (from 12/28 baseline)
- Core: stmts 93→95.1%, funcs 94→96.0%, lines 93→96.1%
- Server: 82→98.6% stmts, 79→95% funcs, 84→100% lines
- webllm: 75→100% all-4D
- llm: 66→100% all-4D

### Tests

- **651 tests** (from 544 baseline), zero regressions
- +107 tests across all packages
- 19 commits by Lambertyan
