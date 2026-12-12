# Changelog

## [Unreleased]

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
