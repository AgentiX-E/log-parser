# LLM integration

The model is optional. When you inject one, it is used for exactly two things, in this
order, and it is never asked to do work the data plane can already do.

| Stage               | Trigger                      | Purpose                                                         |
| ------------------- | ---------------------------- | --------------------------------------------------------------- |
| **Miss resolution** | a line Drain could not place | learn a template for a group the tree has never seen            |
| **Template review** | after the misses settle      | adjudicate the literals of clusters that were grouped correctly |

## The contract

```ts
interface ILLMProvider {
  readonly modelId: string;
  extractTemplate(samples: readonly string[]): Promise<LlmTemplateResult>;
}

interface LlmTemplateResult {
  template: string; // "user <*> logged in"
  variables: readonly VariableAnnotation[];
  confidence: number; // 0..1
  usage?: { promptTokens: number; completionTokens: number };
}
```

That is the whole requirement. Implement it and the pipeline can use your model — a local
runtime, a gateway, a fine-tune, a mock in a test.

Batching is a separate, optional capability:

```ts
interface IBatchLLMProvider extends ILLMProvider {
  readonly supportsBatching: true;
  extractTemplateBatches(
    groups: readonly (readonly string[])[],
    options?: { currentTemplates?: readonly string[] },
  ): Promise<LlmBatchExtractionResult>;
}
```

`supportsBatching()` narrows at runtime, so a provider written against `ILLMProvider` alone
keeps working — it just costs more, because every group pays for the system prompt itself.

## Writing a provider

```ts
import type { ILLMProvider, LlmTemplateResult } from '@agentix-e/log-parser-core';

export class MyProvider implements ILLMProvider {
  readonly modelId = 'acme/log-parser-1';

  async extractTemplate(samples: readonly string[]): Promise<LlmTemplateResult> {
    const response = await fetch('https://acme.example/v1/parse', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.ACME_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ samples }),
    });
    const body = (await response.json()) as {
      template: string;
      confidence: number;
      usage: { input_tokens: number; output_tokens: number };
    };
    return {
      template: body.template,
      variables: [],
      confidence: body.confidence,
      usage: {
        promptTokens: body.usage.input_tokens,
        completionTokens: body.usage.output_tokens,
      },
    };
  }
}
```

Three rules that matter more than they look:

1. **Report usage.** Without it, cost reports read as `$0` — the one number a cost
   comparison depends on. Different SDKs name the fields differently (`promptTokens` vs
   `inputTokens`); normalise them inside the provider, not in the caller.
2. **Return an empty template rather than a guess** when a group is unreadable. The caller
   keeps its deterministic template in that case, so a partial answer degrades to _no_
   answer instead of a wrong one.
3. **Never invent structure for a review call.** When `currentTemplates` is supplied the
   model is editing, not generating; an answer with a different token count is rejected.

## The shipped provider

```ts
import { OpenAICompatibleProvider } from '@agentix-e/log-parser-llm';

const provider = new OpenAICompatibleProvider({
  provider: 'deepseek', // ollama | openai | deepseek | anthropic | custom
  model: 'deepseek-chat',
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: undefined, // override for gateways and self-hosted
});
```

Any OpenAI-compatible endpoint works through `provider: 'custom'` plus `baseURL`, which is
how gateways, vLLM, LM Studio and corporate proxies are supported without a new provider
class.

Every request is bounded by `requestTimeoutMs` (default **120,000 ms**). A stalled socket
fails the call instead of hanging the pipeline forever, and the batch parser degrades that
pack to the deterministic templates it already held; raise it for a reasoning model or a
large batch, lower it for a gateway with a strict budget. A timed-out call is not
remembered as an unsupported structured-output endpoint, so the next call still uses the
cheaper schema path.

## Batching: the largest cost lever

Without batching, N clusters cost N copies of the system prompt, the rules and the JSON
schema. With it, they cost one copy per pack:

```ts
const pipeline = new LogParserPipeline({
  llmProvider: provider,
  layers: { controlPlane: { batch: { maxClustersPerCall: 8, maxEstimatedTokensPerCall: 6000 } } },
});
```

Two limits, both enforced: a pack holds at most `maxClustersPerCall` groups, and the
packer refuses to exceed `maxEstimatedTokensPerCall` by splitting the pack. Answers carry
an explicit `index` rather than relying on array order, so a model that drops or reorders
groups produces a detectable misalignment instead of a silent one.

### What it costs in practice

Measured on the 16 LogHub-2k corpora (32,000 lines) with `deepseek-chat` and the default
batching: **12,353–12,969 tokens per 1,000 lines** and **$0.00590–$0.00619 per 1,000 lines**
at list prices — about **$0.19–$0.20 for the whole 32,000-line pass**. The deterministic
path on the same corpora spends zero tokens and scores higher (81.4% against 77.7% FTA), so
the model is an accuracy tool for lines the data plane cannot resolve, not a default.

Two hard ceilings exist for budgets: `layers.controlPlane.budget` stops spending at a
configured token or dollar limit (`stats.budgetExhausted` counts refusals), and
`maxEstimatedTokensPerCall` splits a pack instead of sending it oversized. A run that
exhausts its budget keeps the data-plane answers it already had.
[Evaluation](./evaluation.md#cost) records the per-call arithmetic and the repeat protocol
for telling a real difference from provider variance.

## One answer, many clusters

A partition is a group of misses that looked similar to a clustering heuristic — it is not a
claim that they are the same event. The model answers once per partition, and the pipeline
then decides **per cluster** whether that answer applies. Two gates, both of which must pass:

| Gate       | Question                                                        | Why it exists                                                                                                                     |
| ---------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| coverage   | does the answer match every recorded member of the cluster?     | an answer that cannot describe the lines it was derived from is a guess about a different event                                   |
| generality | is the answer **at least as general** as the template in force? | a more specific template still matches its own members, so coverage alone accepts an answer that replaces wildcards with literals |

Generality is a partial order, not a similarity score: the answer may turn a literal into a
placeholder, and may not turn a placeholder into a literal. The measurement behind the second
gate is the first hybrid readback: answers of the form

```text
in force   BLOCK* ask <*>:<*>   to delete <*> …
answer     BLOCK* ask <*>:50010 to delete blk_<NUM> …
```

passed the coverage gate for every cluster they were derived from, were written back, and cost
**73.9pp of FTA on HDFS** (93.3% → 19.4%). The direction of that edit is the whole problem: the evidence is a
bounded sample of the cluster, so a sample can prove that a literal _appears_ and never that it
_always_ appears. Widening is verifiable from a sample — one member the answer fails to match is
grounds for refusal — and narrowing is not, so it is refused by construction.

Frame completion is the one mechanism allowed to narrow a wildcard, and it is allowed because
its literal is derived from the members' own tokens rather than from a model's answer, and the
coverage gate verifies it for that cluster. The exclusion is written at the call site, not
implied.

Two consequences worth knowing before you tune anything:

- **A refusal is free, a wrong adoption is not.** Accepting an answer can now only widen a
  cluster, so a wrong answer costs accuracy only where it verifiably describes the lines.
  Rejections cost tokens, not quality.
- **Only answers that cover several clusters can improve grouping.** That is the case worth
  paying for — one template that unifies two spellings of the same event. If your corpus has
  one cluster per partition, the control plane cannot help it, and the deterministic engine is
  the cheaper correct answer.

`pipeline.stats` reports the decision:

```ts
const { adoptedClusters, refusedClusters, llmCalls } = pipeline.stats;
// adoptedClusters === 0 after a run means the model contributed nothing on this corpus.
```

## Template review

Review answers the question miss resolution cannot: _is this literal really a literal?_

```text
current: request routed to checkout service
[1] request routed to checkout service
[2] request routed to checkout service
```

Nothing in those lines varies, so no frequency heuristic can tell that `checkout` is a
value. A model that knows service names can. The pipeline therefore sends review requests
with the current template attached, and judges the answer like this:

| Check        | Rejected when                                                            |
| ------------ | ------------------------------------------------------------------------ |
| empty        | the answer carries no template                                           |
| restructured | the token count changed (would move the cluster in the prefix tree)      |
| unchanged    | the answer equals the current template                                   |
| confidence   | `confidence < minConfidence`                                             |
| coverage     | the answer explains < `minCoverage` of the cluster's own sampled members |
| narrowing    | the answer has **fewer** placeholders than the current template          |
| unsupported  | the answer no longer matches **every recorded member** of the cluster    |
| collision    | the answer also matches a **different** cluster's event                  |

The narrowing rule is what makes review safe: it may generalise a template, never
specialise it. A pass can therefore leave accuracy unchanged, but it cannot lower it —
which is exactly what a first version of this stage did when a model answered without
seeing the current template and "repaired" `user <*>` back into `user root`.

The last two checks exist because a review answer is a **write**: it replaces the template
the data plane already committed to, and unlike the batch path there is no alias to fall
back on. `coverage` looks at three sampled lines with a token-level metric; `unsupported`
looks at every recorded member with a whole-template match, so an answer that explains the
three it was shown and orphans the fourth is refused. `collision` catches the case a
per-cluster judgement cannot see — an answer that is right about its own cluster and also
describes a sibling:

```text
cluster A  disk read <*> bytes from sda
cluster B  disk read <*> bytes from sdb
answer     disk read <*> bytes from <*>     ← correct for A, swallows B
```

Both refusals cost nothing but the tokens already spent: the cluster keeps the template
Drain built, which is the measured baseline. `pipeline.stats.reviewUnsupported` and
`reviewCollisions` count them separately, so a run tells you which gate fired.

They compile the template with the **data plane's own vocabulary**. A chain that emits
`<BLOCK_ID>` or `<HEX>`, or a placeholder written inside a token (`id[<HEX>]`), is read the
way the chain meant it; `at Thread.run(<init>)` stays a literal. Get this wrong and the gate
refuses work it should accept — silently, because a refused answer looks exactly like a
model that answered badly. `pipeline.placeholderLexicon` exposes the vocabulary if you
implement a gate of your own.

Cost control for review:

```ts
layers: {
  controlPlane: {
    templateReview: {
      enabled: true,
      minClusterSize: 4,   // the long tail is not worth a round-trip
      maxClusters: 512,    // hard ceiling per flush
      samplesPerCluster: 3,
    },
    budget: { maxCalls: 200, maxTokensPerThousandLines: 5_000 },
  },
}
```

## Weak and strong models

The contract does not care whether the model reasons. In practice:

|                | Weak / non-reasoning                                 | Strong / reasoning                   |
| -------------- | ---------------------------------------------------- | ------------------------------------ |
| Good at        | batching many simple groups, copy-editing a template | ambiguous literals, unusual formats  |
| Costs          | few tokens, fast                                     | more tokens, slower                  |
| Where it helps | miss resolution on well-masked logs                  | template review on semantic literals |

Because the interface is identical, you can route between them:

```ts
const pipeline = new LogParserPipeline({
  localLlmProvider: cheapProvider, // small model for volume
  remoteLlmProvider: strongProvider, // called when the local answer is weak
});
```

`ModelRouter` chooses per batch, and per-model token usage is reported in
`stats.modelStats`, so the split is measurable rather than assumed.

**Measured, and the table above is a hypothesis it did not confirm.** On Android — 2,000 lines,
one corpus, the same pipeline — replacing `deepseek-chat` with `deepseek-reasoner` moved FTA from
51.8% to 49.7% while deterministic stays at 66.7%, at **185,137 tokens per 1,000 lines** (13×, and
19 minutes of wall clock against 43 seconds for four corpora on the chat model). The interface is
provider-agnostic and the contract holds; what the reasoning model cannot do is fix a mechanism
whose only admissible move — widening — merges events. A stronger model does not buy a better
answer when the answer that would help is the one the safety gate refuses.

### What a reasoning endpoint actually does differently

A reasoning model is not a slower chat model, and the differences are all at the wire, not
in the interface. `deepseek-reasoner` is the reference case:

- **It refuses `response_format`.** The structured-output attempt comes back `400`, so the
  provider falls back to a text call and parses the JSON out of the answer. That refusal is
  remembered for the life of the provider instance: without the memory, every batch pays for
  a request that cannot succeed and then pays again for the answer.
- **It writes `reasoning_content` before it writes the answer.** The provider reads only
  `content`, so a brace inside the reasoning cannot be mistaken for the payload.
- **It can run out of budget mid-object.** `finish_reason: "length"` means the completion
  stopped inside the JSON, and the provider returns _no template_ rather than the truncated
  text: a half-written template would be adopted as a literal and quoted back as an answer.
  Set `maxOutputTokens` to leave room for both the reasoning and the answer.
- **It answers in prose around a fence.** The payload is found as the first balanced JSON
  object, fence-aware, with strings and escapes honoured — trailing prose containing a brace
  no longer turns the whole message into the template.

```ts
const reasoner = new OpenAICompatibleProvider({
  provider: 'deepseek',
  model: 'deepseek-reasoner',
  apiKey: process.env.DEEPSEEK_API_KEY,
  maxOutputTokens: 2048, // room for the reasoning and the object
});
```

Every one of those behaviours is pinned by `tests/contract/reasoningEndpoint.test.ts`, which
stands up a real HTTP endpoint speaking chat-completions rather than mocking the SDK — the
failure modes live in the exchange, so the test has to see the exchange.

## Measuring what the model bought you

```ts
const stats = pipeline.stats;
stats.llmCalls; // round-trips actually made
stats.llmTokensConsumed; // measured, not estimated
stats.tokensPerThousandLines;
stats.costPerThousandLinesUsd; // null when the model has no price entry
stats.reviewedTemplates; // clusters submitted for review
stats.reviewAccepted; // answers that replaced a template
stats.budgetExhausted; // refusals by the budget guard
```

Ablations in `benchmark/systems.ts` switch one mechanism off at a time so the contribution
of each is a number, not a claim:

```bash
pnpm benchmark:ablation   # engine+llm vs no-review / no-dbscan / random-sampling / no-reflection
```
